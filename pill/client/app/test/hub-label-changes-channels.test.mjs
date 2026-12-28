// The hub's own machine named by its container (`box-node-…`, a Docker id) reads "Pill hub" in a contact's Changes,
// those kept from before the hub wrote it so included, and in a channel's "Runs on" (the Assistant's channel page and
// Settings'). Every other machine, and a hub's machine a person named, reads as it is. Pure, no page: the live app is
// in hub-label-changes-channels-shots.mjs. The places' own words are places-hub-label.test.mjs's.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";
import { asEnglish } from "./i18n-english.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const source = (rel) => asEnglish(readFileSync(resolve(SRC, rel), "utf8"));
const W = await load("settings/placesWords");
const L = await load("assistant/logic");

const HUB = "nod_01JD0000000000000000000001";
const MAC = "nod_01JD0000000000000000000002";
const RAW = "box-node-04518fd945048e5b";
const DOCKER = "3f9c2a1b7d4e";
const nodes = (hub = RAW, mac = "Studio Mac") => [
  { id: HUB, name: hub },
  { id: MAC, name: mac },
];

test("changeWords: a kept change naming the hub's container reads Pill hub, its Isolated VM and an undo too", () => {
  const say = W.changeWords(nodes(), HUB);
  for (const [was, now] of [
    [`Approved Sam as Trusted on iMessage, runs on ${RAW}`, "Approved Sam as Trusted on iMessage, runs on Pill hub"],
    [`Approved Sam as Trusted on iMessage, runs on ${RAW}, Isolated VM`, "Approved Sam as Trusted on iMessage, runs on Pill hub, Isolated VM"],
    [`Sam: now runs on ${RAW}`, "Sam: now runs on Pill hub"],
    [`Sam: renamed from Samuel, now runs on ${RAW}, Isolated VM, linked their agent`, "Sam: renamed from Samuel, now runs on Pill hub, Isolated VM, linked their agent"],
    [`Undid: Sam: now runs on ${RAW}`, "Undid: Sam: now runs on Pill hub"],
    [`Sam: now runs on ${RAW.toUpperCase()}`, "Sam: now runs on Pill hub"],
  ])
    assert.equal(say(was), now);
});

test("changeWords: only the hostname the hub's machine goes by now, whatever its case and kind", () => {
  for (const host of [RAW, "box-node-a-1", DOCKER, "0a".repeat(16), "0a".repeat(32)]) {
    const say = W.changeWords(nodes(host), HUB);
    assert.equal(say(`Sam: now runs on ${host}, Isolated VM`), "Sam: now runs on Pill hub, Isolated VM", host);
    assert.equal(say(`Sam: now runs on ${host.toUpperCase()}`), "Sam: now runs on Pill hub", host);
  }
  // One it had before, or one a person has since named: whose it was is no longer known, so it stays as written.
  for (const now of ["box-node-new", "Studio server"]) assert.equal(W.changeWords(nodes(now), HUB)(`Sam: now runs on ${RAW}`), `Sam: now runs on ${RAW}`, now);
});

test("changeWords: another machine's container hostname stays as written, before and after that machine is renamed", () => {
  for (const hub of [RAW, "Studio server"])
    for (const mac of [DOCKER, "Build box"]) {
      const say = W.changeWords(nodes(hub, mac), HUB);
      for (const text of [`Sam: now runs on ${DOCKER}`, `Sam: now runs on ${DOCKER}, Isolated VM`, `Approved Sam as Trusted on iMessage, runs on ${DOCKER}`, `Undid: Sam: now runs on ${DOCKER}`]) assert.equal(say(text), text, `${hub}, ${mac}`);
    }
});

test("changeWords: with no hub machine known, nothing is reworded", () => {
  for (const [list, local] of [
    [nodes(), null],
    [nodes(), undefined],
    [nodes(), ""],
    [[], HUB],
    [[{ id: MAC, name: RAW }], HUB],
    [nodes(""), HUB],
  ])
    for (const text of [`Sam: now runs on ${RAW}`, `Sam: now runs on ${DOCKER}, Isolated VM`, "Sam: now runs on This machine"]) assert.equal(W.changeWords(list, local)(text), text);
});

test("changeWords: a name a person chose and words that name no machine stay as written", () => {
  const say = W.changeWords(nodes(), HUB);
  for (const text of [
    "Sam: now runs on Studio server",
    "Sam: now runs on Studio server, Isolated VM",
    "Sam: now runs on boat.dev",
    "Sam: now runs on a place that is gone",
    `Sam: now runs on ${RAW} spare`,
    "Sam: now runs on 3f9c2a1b7d4",
    "Sam: now runs on box-node-",
    `Sam: renamed from ${RAW}`,
    `Sam: renamed from ${RAW}, now runs on Studio Mac`,
    `Blocked ${RAW} on Telegram`,
    "",
  ])
    assert.equal(say(text), text);
});

test("changeWords: This machine, the hub's own place, reads as its machine does", () => {
  assert.equal(W.changeWords(nodes(), HUB)("Sam: now runs on This machine"), "Sam: now runs on Pill hub");
  assert.equal(W.changeWords(nodes("Studio server"), HUB)("Sam: now runs on This machine"), "Sam: now runs on Studio server");
});

test("a contact's Where it runs says the hub's own place as Changes does", () => {
  const at = (name, hub) => L.targetWords("place:p1", [], [place("p1", name, HUB)], nodes(hub), HUB);
  assert.equal(at("This machine", RAW), "Pill hub");
  assert.equal(at("This machine", "Studio server"), "Studio server");
  assert.equal(at("Shed", RAW), "Shed", "a name a person chose");
  assert.equal(L.missingTarget("place:p1", [], [place("p1", "This machine", HUB)], nodes(), HUB).name, "Pill hub");
});

const place = (id, name, node, kind = "node") => ({ id, name, kind, ...(node ? { node } : {}) });

test("placeLabel: a channel's place on the hub's own machine reads Pill hub while its container named it", () => {
  assert.equal(W.placeLabel(place("p1", RAW, HUB), nodes(), HUB), "Pill hub");
  assert.equal(W.placeLabel(place("p1", "Shed", HUB), nodes(), HUB), "Shed", "a name a person chose");
  assert.equal(W.placeLabel(place("p1", RAW, MAC), nodes(), HUB), RAW, "another machine is never renamed");
  assert.equal(W.placeLabel(place("p1", RAW), nodes(), HUB), RAW, "a place on no known machine");
  assert.equal(W.placeLabel(place("p1", RAW, HUB), nodes(), ""), RAW, "before the hub's own machine is known");
  assert.equal(W.placeLabel(undefined, nodes(), HUB), "", "no place: blank, for the caller's own words");
  // Still called what the hub called it: its machine's name, as where a thread runs says it.
  assert.equal(W.placeLabel(place("p1", "This machine", HUB), nodes(), HUB), "Pill hub");
  assert.equal(W.placeLabel(place("p1", "This machine", HUB), nodes("Studio server"), HUB), "Studio server");
  assert.equal(W.placeLabel(place("p1", "This machine", HUB), [], HUB), "This machine", "its machine not read yet");
  assert.equal(W.placeLabel(place("p1", "This machine", MAC), nodes(), HUB), "This machine", "another machine's");
});

test("runsOnPlaces: only the place a channel is set to already, by the name placeLabel says", () => {
  const places = [place("p1", RAW, HUB), place("p2", "Studio Mac", MAC), place("p3", "Hub", undefined, "hub")];
  assert.deepEqual(W.runsOnPlaces(places, nodes(), HUB, ""), [], "on the hub: nothing to pick, as the hub alone runs channels");
  assert.deepEqual(W.runsOnPlaces(places, nodes(), HUB, "p2"), [{ id: "p2", name: "Studio Mac" }], "set elsewhere: that one alone, no other machine");
  assert.deepEqual(W.runsOnPlaces(places, nodes(), HUB, "p1"), [{ id: "p1", name: "Pill hub" }]);
  assert.deepEqual(W.runsOnPlaces(places, nodes(), HUB, "p3"), [{ id: "p3", name: "Hub" }]);
  assert.deepEqual(W.runsOnPlaces([], nodes(), HUB, "p2"), [{ id: "p2", name: "Another machine" }], "a place not read (yet): still said, so the channel can be moved back");
});

test("the screens read them: Changes, the Assistant's channel page, Settings' picker and channel page", () => {
  assert.match(source("assistant/parts.tsx"), /createMemo\(\(\) => changeWords\(props\.nodes, props\.localNode\)\)[\s\S]*<span class="aw">\{words\(\)\(str\(e\(\)\.summary\)\)\}<\/span>/);
  assert.match(source("assistant/Approved.tsx"), /<Changes entries=\{history\(\)\} nodes=\{ctx\.d\.nodes\(\)\} localNode=\{ctx\.localNode\(\)\} \/>/);
  // "Pill hub, Isolated VM" wraps before the machine, never leaving "VM" alone on a phone.
  assert.match(source("design/assistant.css"), /\.aaud \.aw\{text-wrap:balance\}/);
  assert.match(source("assistant/Lines.tsx"), /runsOnPlaces\(places\(\), ctx\.d\.nodes\(\), str\(ctx\.d\.workspace\(\)\?\.local_node\), str\(props\.c\.place\)\)/);
  assert.match(source("assistant/Lines.tsx"), /\["", "The hub"\] as const, \.\.\.runsOn\(\)\.map/);
  const settings = source("settings/Channels.tsx");
  assert.match(source("assistant/Lines.tsx"), /<Show when=\{runsOn\(\)\.length > 0\}>/);
  assert.match(settings, /<Show when=\{runsOn\(\)\.length > 0\}>/);
  assert.match(settings, /name: "The hub" \}, \.\.\.runsOn\(\)\.map/);
  assert.match(settings, /const placeName = \(id: unknown\) => placeLabel\(/);
  for (const text of [source("assistant/Lines.tsx"), settings]) assert.doesNotMatch(text, /str\(places\(\)\.find\([^\n]*\?\.name\)/, "no place named past placeLabel");
});
