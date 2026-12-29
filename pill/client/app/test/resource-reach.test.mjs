// Who uses a resource (something only so many threads may hold at once), with no page: `reach.set` names it as
// `{ kind: "resource", resource }`, the reach sent as the record keeps it; a narrowed reach refused because work holds
// it (`conflict`) is said in plain words, by name and never an id, and offers nothing to force, while one refused for
// threads that only stand on the thing (`stranded`) offers to unbind them. General draws the resources, each row
// saying how much is held and who uses it; no new tab, no "Default" badge. The pages drawn are
// `resource-reach-ui.test.mjs`'s.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";
import { asEnglish } from "./i18n-english.mjs";

const R = await load("settings/resourceReach", { "@pill/sync": 'import { isEverywhere, tidy } from "../../../sync/src/reach";' });
const T = await load("settings/tabs");
const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const source = (path) => asEnglish(readFileSync(resolve(SRC, path), "utf8"));
const RAW_ID = /\b[a-z]{2,8}_[0-9A-HJKMNP-TV-Z]{20,}\b/;

test("reach.set names a resource by its id, the reach tidied as the record keeps it", () => {
  const gpu = { id: "res_01M9P8ACC7DKAP48YGQ4ZAX4BF", name: "GPU box", at_once: 2, holders: [] };
  assert.deepEqual(R.resourceTarget(gpu), { kind: "resource", resource: "res_01M9P8ACC7DKAP48YGQ4ZAX4BF" });
  const picked = { projects: { kind: "compartments", compartments: ["cmp_z", "cmp_a", "cmp_z"] }, threads: { kind: "none" }, lines: [], except: [] };
  assert.deepEqual(R.reachSetArgs(R.resourceTarget(gpu), picked, false), {
    target: { kind: "resource", resource: "res_01M9P8ACC7DKAP48YGQ4ZAX4BF" },
    reach: { projects: { kind: "compartments", compartments: ["cmp_a", "cmp_z"] }, threads: { kind: "none" } },
    force: false,
  });
  assert.equal(R.reachSetArgs(R.resourceTarget(gpu), picked, true).force, true);
});

test("a resource held or waited on is a conflict: said by name, never an id, and nothing offered to force", () => {
  // The record's words (pill-record reach.rs, `reach_set` with `resource_uses`).
  const reason =
    "GPU box is used by the thread Held work (thr_01M9TXDHNVSGE416VZ2Z9B9VYW), Fix login (itm_01M9P8ACC7DKAP48YGQ4ZAX4BF), the routine Nightly (rtn_01M9Q4ZK5RJNZQ3PFNZ0HWAC3D), which that reach leaves out: move or clear them first";
  const said = R.reachRefusal(reason);
  assert.equal(said, "GPU box is used by the thread Held work, Fix login, the routine Nightly, which that reach leaves out: move or clear them first");
  assert.ok(!RAW_ID.test(said), said);
  assert.equal(R.offersUnbind("conflict", false), false, "a conflict offers no unbind");
  // A job, and a thread with no title, are named by their id alone: said as "a job", "a thread".
  const job = R.reachRefusal("GPU box is used by the job job_01M9TXDHNVSGE416VZ2Z9B9VYW, the thread thr_01M9TXDHNVSGE416VZ2Z9B9VYW, which that reach leaves out: move or clear them first");
  assert.equal(job, "GPU box is used by a job, a thread, which that reach leaves out: move or clear them first");
  assert.ok(!RAW_ID.test(job), job);
});

test("threads that only stand on it (stranded) are offered to be unbound, once, for that reach", () => {
  assert.equal(R.offersUnbind("stranded", false), true);
  assert.equal(R.offersUnbind("stranded", true), false, "already forced: not offered again");
  for (const why of ["", "conflict", "invalid", "not_allowed", "expect"]) assert.equal(R.offersUnbind(why, false), false, why);
  const said = R.reachRefusal("That reach of Spare box would leave out Pinned errand (thr_01M9TXDHNVSGE416VZ2Z9B9VYW): move them first, or force it to unbind them");
  assert.equal(said, "That reach of Spare box would leave out Pinned errand: move them first, or force it to unbind them");
  assert.equal(R.reachRefusal(""), "Not changed");
});

test("a refusal's threads in the record's own words (Strand::words): by title, or as a thread, never an id", () => {
  // pill-record reach.rs `Strand::words`: "the thread {title} ({id}) through …", or "the thread {id} through …" untitled.
  const id = "thr_01M9TXDHNVSGE416VZ2Z9B9VYW";
  const said = R.reachRefusal(`That reach of Spare box would leave out the thread Pinned errand (${id}) through its place, the thread ${id} through its account and its place: move them first, or force it to unbind them`);
  assert.equal(said, "That reach of Spare box would leave out the thread Pinned errand through its place, a thread through its account and its place: move them first, or force it to unbind them");
  assert.ok(!RAW_ID.test(said), said);
  const running = R.reachRefusal(`That reach of Spare box would leave out the thread ${id} through the hub's own machine, running there now: let it finish or move it first`);
  assert.equal(running, "That reach of Spare box would leave out a thread through the hub's own machine, running there now: let it finish or move it first");
});

test("a long list is said with three names and how many more; a resource an agent named in code words is still said", () => {
  const ids = ["01M9TXDHNVSGE416VZ2Z9B9VY1", "01M9TXDHNVSGE416VZ2Z9B9VY2", "01M9TXDHNVSGE416VZ2Z9B9VY3", "01M9TXDHNVSGE416VZ2Z9B9VY4", "01M9TXDHNVSGE416VZ2Z9B9VY5"];
  const many = ids.map((id, i) => `the thread Build ${i + 1} (thr_${id})`).join(", ");
  const said = R.reachRefusal(`gpu_slot is used by ${many}, the job job_${ids[0]}, which that reach leaves out: move or clear them first`);
  assert.equal(said, "gpu_slot is used by the thread Build 1, the thread Build 2, the thread Build 3 and 3 more, which that reach leaves out: move or clear them first");
  assert.ok(!RAW_ID.test(said), said);
  assert.ok(said.length < 240, said);
  // A dot in its name (`boat.dev`, `README.md`) reads as code to `plainWords`: one of the record's sentences is said whole.
  assert.equal(
    R.reachRefusal(`boat.dev is used by the thread Ship it (thr_${ids[0]}), which that reach leaves out: move or clear them first`),
    "boat.dev is used by the thread Ship it, which that reach leaves out: move or clear them first",
  );
  // The thing's own name is said as it is written, never capitalised: a brand, a camel-cased or a hyphenated name.
  for (const name of ["pill.dev runner", "iPhone rig", "mac-mini", "gpu_slot"]) {
    assert.equal(
      R.reachRefusal(`${name} is used by the thread Ship it (thr_${ids[0]}), which that reach leaves out: move or clear them first`),
      `${name} is used by the thread Ship it, which that reach leaves out: move or clear them first`,
      name,
    );
  }
  assert.equal(R.reachRefusal(`That reach of README.md would leave out Notes (thr_${ids[1]}): move them first, or force it to unbind them`), "That reach of README.md would leave out Notes: move them first, or force it to unbind them");
  // A sentence of no known shape still goes through `plainWords`: code words or a leftover id are never shown.
  assert.equal(R.reachRefusal("serde_json::Error at line 1"), "Not changed");
  assert.equal(R.reachRefusal(`gpu_slot is used by thr_${ids[2]}, which that reach leaves out: move or clear them first`), "Not changed", "an id the record left bare");
});

test("a resource's row says how much of it is held, and its stock", () => {
  assert.equal(R.resourceUse({ at_once: 1, holders: [] }), "Free");
  assert.equal(R.resourceUse({ at_once: 1, holders: [{ by: { kind: "thread", thread: "thr_x" } }] }), "In use");
  assert.equal(R.resourceUse({ at_once: 3, holders: [] }), "Free");
  assert.equal(R.resourceUse({ at_once: 3, holders: [{}, {}] }), "2 of 3 in use");
  assert.equal(R.resourceUse({ at_once: 2, stock: { amount: 40, unit: "GB" }, holders: [{}] }), "1 of 2 in use, 40 GB left");
  // A plain number, as it was written before the words were said by key: no comma in it.
  assert.equal(R.resourceUse({ at_once: 1, stock: { amount: 1500 }, holders: [] }), "Free, 1500 left");
  assert.equal(R.resourceUse({}), "Free", "a row with nothing said: free");
  // `at_once` lowered under its holders (`resource.update`): the true count, never clamped.
  assert.equal(R.resourceUse({ at_once: 2, holders: [{}, {}, {}] }), "3 of 2 in use");
  assert.equal(R.resourceUse({ at_once: 1, holders: [{}, {}] }), "2 of 1 in use");
  // Low in words, not only in its colour (WCAG 1.4.1).
  assert.equal(R.resourceUse({ at_once: 1, holders: [], stock: { amount: 5, unit: "GB", low: 10 } }), "Free, 5 GB left, running low");
  assert.equal(R.resourceUse({ at_once: 1, holders: [], stock: { amount: 40, unit: "GB", low: 10 } }), "Free, 40 GB left");
  assert.equal(R.resourceLow({ stock: { amount: 5, unit: "GB", low: 10 } }), true);
  assert.equal(R.resourceLow({ stock: { amount: 10, unit: "GB", low: 10 } }), true, "at the line: low");
  assert.equal(R.resourceLow({ stock: { amount: 40, unit: "GB", low: 10 } }), false);
  assert.equal(R.resourceLow({ stock: { amount: 40, unit: "GB" } }), false, "no line: never low");
  assert.equal(R.resourceLow({}), false);
});

test("Settings search finds Resources and each resource by its name, only while there are any", () => {
  assert.deepEqual(R.resourceFinds([]), []);
  const finds = R.resourceFinds(["GPU box", "Render farm"]);
  assert.deepEqual(finds.map((f) => f.name), ["Resources", "GPU box", "Render farm"]);
  for (const f of finds) assert.deepEqual(f.path, [], "on General's own page");
  assert.match(finds[0].words, /used by/);
  assert.match(source("settings/Settings.tsx"), /\.\.\.resourceFinds\(resourceNames\(\)\)/, "in General's index");
});

test("General draws Resources with Used by and the reach sheet; the System Settings' tabs stay as they are", () => {
  assert.deepEqual([...T.SYSTEM_TABS], ["System", "Memory", "Usage", "Harnesses", "Dictation", "Places", "Integrations", "Assistant", "Devices"]);
  const page = source("settings/Resources.tsx");
  assert.match(page, /useRows\("resource", \(\) => \(\{ kind: "resource", order: \[\{ field: "name" \}\] \}\)\)/);
  assert.match(page, /<LSection name="Resources"/);
  assert.match(page, /value=\{<UsedByValue row=\{r\(\)\} \/>\}/, "each row says who uses it: Everyone, else Used by and who");
  assert.match(page, /<For each=\{resources\(\)\} keyed=\{\(r\) => str\(r\.id\)\}>/, "rows keyed by id, not by the row object");
  assert.match(page, /detailKey=\{rowKey\(str\(r\(\)\.id\)\)\}/, "focus comes back to the row");
  assert.match(page, /<ReachSheet target=\{resourceTarget\(r\(\)\)\} row=\{r\(\)\} name=\{nameOf\(r\(\)\)\} done=\{done\} \/>/, "the open sheet, under its resource's own row");
  assert.ok(!/us-res/.test(page), "no class nothing reads");
  assert.ok(!/Default/.test(page), "no Default badge");
  const general = source("settings/Settings.tsx");
  assert.match(general, /<\/LSection>\s*<ResourcesSection \/>\s*<SidebarSections \/>\s*<LSection name="This device"/, "after Workspace, before Sidebar and This device");
  // The sheet keys off the record's `why`, never the words: a conflict never shows "Unbind them and save".
  const reach = source("settings/Reach.tsx");
  assert.match(reach, /setStranded\(offersUnbind\(rejected\(\), force\)\)/);
  assert.match(reach, /act\("reach\.set", reachSetArgs\(props\.target, value\(\), force\)\)/);
  // No heading on the sheet: where it takes a list's place, the resource's own row above it names what it sets.
  assert.match(reach, /export function ReachSheet\(props: \{ target: ReachTarget; row: Row; name: string; done: \(\) => void \}\)/);
  assert.match(reach, /<Sheet label=\{`Who uses \$\{props\.name\}`\} class="rch"/);
});
