// UI/UX Audit Wave B (#32919), Settings > Places: UX-06 (the machines are labeled rows, not a table a name is cut in at
// 1024px) and UX-24 (one coherent Threads/State model, a hub named for a person, labeled slots, no "Not said", the
// idle field's name, no mid-dot). The pure words read from their source; what the page draws read from its text.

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
const TSX = source("settings/Places.tsx");
const CSS = source("design/places2.css");

test("UX-24: the hub's machine is named for a person, never by a container's hostname", () => {
  assert.equal(W.hubLabel("box-node-01ma7zs0bk5zj8tq"), "Pill hub");
  assert.equal(W.hubLabel("box-node-3f9c2a1b"), "Pill hub");
  assert.equal(W.hubLabel("3f9c2a1b7d4e"), "Pill hub", "a Docker container's short id");
  assert.equal(W.hubLabel("3f9c2a1b7d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8"), "Pill hub", "a container's full id");
  assert.equal(W.hubLabel(""), "Pill hub");
  assert.equal(W.hubLabel("  "), "Pill hub");
  for (const name of ["Studio server", "Rowan's MacBook Pro", "my-server", "box-node", "node-1", "build-box-2"]) assert.equal(W.hubLabel(name), name, name);
  assert.equal(W.isContainerHost("box-node-abc123"), true);
  assert.equal(W.isContainerHost("Studio server"), false);
  // The hub's name on Places and its page reads through it, and a hub-run node's row too.
  assert.match(TSX, /const hostName = \(\) => hubLabel\(str\(host\(\)\.name\) \|\| str\(local\(\)\?\.name\)\);/);
  assert.match(TSX, /const shownName = \(\) => machineName\(n\(\)\);/);
});

test("UX-24: slots are labeled as active, and Threads and State never contradict", () => {
  assert.equal(W.slotsLabel(3, 48), "3 of 48 active");
  assert.equal(W.slotsLabel(0, 1), "0 of 1 active");
  assert.equal(W.slotsLabel(1, 0), "1 thread", "no cap: the count alone");
  assert.equal(W.slotsLabel(2, 0), "2 threads");
  // A place switched off takes no threads: "Off", whatever the machine itself says in State.
  assert.equal(W.threadsLabel({ placeOff: true, up: true, busy: 0, cap: 4 }), "Off");
  assert.equal(W.threadsLabel({ placeOff: true, up: false, busy: 0, cap: 4 }), "Off");
  assert.equal(W.threadsLabel({ placeOff: false, up: false, busy: 0, cap: 4 }), "", "offline or off: nothing said");
  assert.equal(W.threadsLabel({ placeOff: false, up: true, busy: 3, cap: 48 }), "3 of 48 active");
  assert.doesNotMatch(TSX, /"Switched off";\s*\n\s*if \(!online/, "the machine's Threads no longer says Switched off");
  assert.match(TSX, /const threadsCell = \(\) => threadsLabel\(\{ placeOff: place\(\)\?\.state === "off"/);
  // Every slot fraction on the page goes through the one label.
  assert.doesNotMatch(TSX, /\$\{[^}]+\} of \$\{[^}]+\}`/, "a bare `x of y` left");
  assert.match(TSX, /<LRow name="Threads" value=\{acc\(\)\.state === "off" \? "Off" : slotsLabel\(/);
});

test("UX-24: an unknown system is left out, the idle field is Idle timeout (min), and no mid-dot", () => {
  assert.doesNotMatch(TSX, /Not said/);
  assert.match(TSX, /<Show when=\{osOf\(\)\}>\s*<LRow name="System" value=\{osOf\(\)\} \/>\s*<\/Show>/);
  assert.match(TSX, /name="Idle timeout \(min\)"/);
  assert.doesNotMatch(TSX, /Keep idle, minutes/);
  assert.doesNotMatch(TSX, /·/);
  assert.match(TSX, /"On, local only" : "On, remote"/);
  assert.equal(W.seenLabel("Offline, seen 3 min ago"), "Seen 3 min ago");
  assert.equal(W.seenLabel("Offline, seen 13 Dec"), "Seen 13 Dec");
  assert.equal(W.seenLabel("Offline, seen 13 Dec 2025"), "Seen 13 Dec 2025");
  assert.equal(W.seenLabel("Offline"), "");
  // Away for its update or just after the hub's start: the State says which, as it says Offline.
  assert.equal(W.seenLabel("Updating, seen 3 min ago"), "Seen 3 min ago");
  assert.equal(W.seenLabel("Reconnecting"), "");
  assert.equal(W.seenLabel("12 s ago"), "12 s ago");
});

test("UX-06: the machines are a list of labeled rows, never a table, and a name is never cut", () => {
  assert.doesNotMatch(TSX, /us-table|\bptb\b|<table|<thead|<tr\b|<td\b/);
  assert.match(TSX, /<ul class="nds" aria-labelledby="nds-h">/);
  const list = TSX.slice(TSX.indexOf("// The list's row (UX-06)"), TSX.indexOf("// The machine's page (7.12"));
  assert.ok(list.length > 500, "the list's row");
  assert.deepEqual([...list.matchAll(/<span class="ndf-k">([^<]+)<\/span>/g)].map((m) => m[1]), ["Threads", "Heartbeat", "State"]);
  for (const f of ["threads", "beat", "state"]) assert.ok(list.includes(`<span class="ndf" data-f="${f}">`), f);
  assert.match(list, /<span class="pac">\s*<Show when=\{nodeMore\(n\(\)\)\} fallback=\{<Ic i="i-chev" class="ic s cv" \/>\}>\s*\{\(mo\) => <LMore \{\.\.\.mo\(\)\} \/>\}/, "the quick acts are behind the row's More");
  assert.match(CSS, /\.plc2 \.pls-nodes \.nds>li\.ndr\{[^}]*grid-template-columns:subgrid/);
  assert.match(CSS, /\.plc2 \.pls-nodes \.nds \.pnm-in \.pnm-h>\.one\{[^}]*white-space:normal;overflow-wrap:anywhere/);
  assert.doesNotMatch(CSS, /\.ptb\.nds/, "no rule left for the table");
  const debt = JSON.parse(readFileSync(resolve(SRC, "../test/layout-lint.uux-debt.json"), "utf8"));
  for (const views of Object.values(debt["uux-legacy-container"])) assert.ok(!(views["Settings > Places"] ?? []).includes("table.us-table.ptb.nds"), "the table's debt is paid");
});

test("Step 4 (P2-5, Minor 10): one name for a machine everywhere but its Name field, and no \"hub on Pill hub\"", () => {
  const places = source("settings/Places.tsx");
  assert.match(places, /const machineName = \(n: Row \| null \| undefined\) => \(n && str\(n\.id\) === localId\(\) \? hubLabel\(str\(n\.name\)\) : str\(n\?\.name\)\);/);
  for (const use of ["const name = () => machineName(p.n);", "label: `More for ${machineName(n)}`", "const shownName = () => machineName(n());", "const name = machineName(n);", "<b class=\"one\">{machineName(n)}</b>"]) assert.ok(places.includes(use), use);
  // The raw name only where it is edited.
  assert.match(places, /<LText\s+name="Name"\s+value=\{str\(n\(\)\.name\)\}/);
  // The page's title names the hub's machine the same way.
  assert.match(places, /titleOf\(\[\.\.\.r\.nodes\(\), \.\.\.r\.places\(\)\], r\.loaded\(\), a, "Places", \(x\) => \(str\(x\.id\) === r\.localId\(\) \? hubLabel\(str\(x\.name\)\) : str\(x\.name\)\) \|\| "Machine"\)/);
  assert.doesNotMatch(places, /reach the hub on \{props\.host\}\./);
  // Its name only where it has one of its own: "on its own machine" otherwise.
  assert.equal(places.split("starts again only on ${hostName()}.").length, 2);
  assert.match(places, /onHost\(hostName\(\)\) \? `It starts again only on \$\{hostName\(\)\}\.` : "It starts again only on its own machine\."/);
  assert.equal(places.split("The hub keeps running on ${name}.").length, 2);
  assert.match(places, /onHost\(name\) \? ` The hub keeps running on \$\{name\}\.` : " The hub keeps running\."/);
  // A switched-off place's row says Off, as a machine's Threads does, never "0 of N active".
  assert.match(places, /value=\{threadsLabel\(\{ placeOff: acc\(\)\.state === "off", up: true,/);
  // The zero focus-outline rule: the rows draw no outline of their own.
  assert.doesNotMatch(readFileSync(resolve(SRC, "design/places2.css"), "utf8"), /\.nds \.pnm \.an:focus-visible/);
});

test("Review 2 P2-2: the hub's machine named the same in Threads on this machine, its Isolated VM, Computer use, File access, Remote commands and Move hub", () => {
  const places = source("settings/Places.tsx");
  for (const use of ["name={machineName(local())}", "<CuaMachine n={n()} name={machineName(n())}", "<FileAccessMachine n={n()} name={machineName(n())}", "<RemoteCommandsMachine n={n()} name={machineName(n())}", "<b>{str(from().name) ? hubLabel(str(from().name)) : props.host}</b>"]) assert.ok(places.includes(use), use);
  // Its Isolated VMs are an area of their own, which names it by the same `hubLabel`.
  const vms = source("settings/IsolatedVms.tsx");
  for (const use of ["str(n.id) === str(ws()?.local_node) ? hubLabel(str(n.name))", "name={`Isolated VM on ${name()}`}", "title={`Turn off Isolated VMs on ${name()}?`}"]) assert.ok(vms.includes(use), use);
  // One fallback each in Computer use, File access and Remote commands (RC-2).
  assert.equal((places.match(/const name = \(\) => props\.name \|\| str\(props\.n\.name\) \|\| "This machine";/g) ?? []).length, 3);
});
