// An ask's pinned files before they load (`m2`, `itm_01MA7GWAXBG4QS5T34DA9TW05P`): Send notes (N) counts the member's
// own drafts on a file whose view has not told its host yet, read from the hub (`pinDraftIds`), and the view's own
// win once it loads (none too). A file loaded is never read again; the newest read asked for wins; another ask
// starts from none; and the drafts are counted with the one predicate in `startFacts` (M3).

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const read = (f) => readFileSync(resolve(SRC, f), "utf8");
const code = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const pins = await load("asks/askPin");

describe("pinDraftIds: drafts on pinned files not loaded yet", () => {
  test("only the files not loaded are read, all at once; none is an answer too", async () => {
    const asked = [];
    const waiting = [];
    const loaded = new Map([["del_a", { drafts: 3 }]]);
    const run = pins.pinDraftIds(["del_a", "del_b", "del_c"], (id) => loaded.get(id), (id) => {
      asked.push(id);
      return new Promise((done) => waiting.push(() => done(id === "del_b" ? ["dnt_1", "dnt_2"] : [])));
    });
    // Both reads are asked for before either answers: in parallel, never one after the other.
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(asked, ["del_b", "del_c"], "a loaded file is never read");
    waiting.forEach((w) => w());
    const out = await run;
    assert.deepEqual([...out], [["del_b", ["dnt_1", "dnt_2"]], ["del_c", []]]);
  });

  test("a read that fails, throws at once or says nothing is left out; the others still count", async () => {
    const out = await pins.pinDraftIds(["del_x", "del_y", "del_z", "del_w", "del_ok"], () => undefined, (id) => {
      if (id === "del_x") return Promise.reject(new Error("machine away"));
      if (id === "del_y") throw new Error("thrown before a promise");
      if (id === "del_z") return Promise.resolve(null);
      if (id === "del_w") return Promise.resolve(undefined);
      return Promise.resolve(["dnt_ok"]);
    });
    assert.deepEqual([...out], [["del_ok", ["dnt_ok"]]]);
  });

  test("every file loaded: nothing read, nothing counted", async () => {
    let reads = 0;
    const out = await pins.pinDraftIds(["del_a"], () => ({ draftIds: [] }), async () => (reads++, ["dnt_1"]));
    assert.equal(reads, 0);
    assert.equal(out.size, 0);
  });
});

describe("AskPin: Send notes (N) before the pinned file loads", () => {
  const a = code(read("asks/AskPin.tsx"));

  test("the view's drafts win once loaded (none too), else the hub's, else none; the replies that go with them on top", () => {
    assert.match(a, /const draftsOn = \(p: DeliverablePinRecord\) => loaded\(\)\.get\(p\.deliverable\)\?\.draftIds \?\? preloadedDrafts\(\)\.get\(p\.deliverable\) \?\? \[\];/);
    assert.match(a, /const notesOn = \(p: DeliverablePinRecord\) => draftsOn\(p\)\.length \+ repliesToSend\(p\.deliverable, draftsOn\(p\)\);/);
    // pinNotes sums notesOn, which feeds both the ask's own bar (`onNotesCount`) and the answers' words.
    assert.match(a, /const pinNotes = createMemo\(\(\) => pins\(\)\.reduce\(\(n, p\) => n \+ notesOn\(p\), 0\)\);/);
    assert.match(a, /props\.onNotesCount\?\.\(n\);/);
  });

  test("read again on the ask, the line, a refresh and the pins; never on a load (untrack); the newest read wins", () => {
    const at = a.indexOf("const [preloadedDrafts, setPreloadedDrafts]");
    assert.ok(at > 0);
    const block = a.slice(at, a.indexOf("const seqOf", at));
    assert.match(block, /createEffect\(\s*\(\) => \[props\.ask, link\(\), again\(\), pins\(\)\] as const,/);
    assert.match(block, /\(id\) => untrack\(\(\) => loaded\(\)\.get\(id\)\)/);
    assert.match(block, /const asked = \+\+draftsAsked;/);
    assert.match(block, /if \(asked !== draftsAsked \|\| !got\.size\) return;/);
    // Another ask starts from none.
    assert.match(block, /if \(draftsFor !== ask\) \{\s*draftsFor = ask;\s*setPreloadedDrafts\(new Map\(\)\);\s*\}/);
    // Only the deps the effect names are tracked: `loaded()` appears in the block only under untrack.
    assert.equal((block.match(/loaded\(\)/g) ?? []).length, 1);
  });

  test("the member's own drafts, read and counted as everywhere else (M3: one predicate, in startFacts)", () => {
    // Every page of them, as the file's view and the answer's own read (`readStartFacts`) take them: never one page.
    assert.match(a, /listAllNotes\(id, \{ batch_state: "draft", limit: OWN_DRAFTS_MOST \}\)\.then\(\(r\) => ownDrafts\(r\.notes \?\? \[\], me\(\)\)\.map\(\(n\) => n\.id\)\)/);
    assert.match(a, /import \{ listAllNotes, onDeliverableChanged, readPins, sendDeliverableCommand \} from "\.\.\/deliverables\/hubBridge";/);
    assert.doesNotMatch(a, /\blistNotes\(/, "no single-page read of the drafts left");
    assert.match(read("deliverables/readStartFacts.ts"), /listAllNotes\(id, \{ batch_state: "draft", limit: OWN_DRAFTS_MOST \}\)/, "the same read as the answer's");
    assert.match(a, /import \{ OWN_DRAFTS_MOST, ownDrafts \} from "\.\.\/deliverables\/startFacts";/);
    assert.doesNotMatch(a, /batch_state === "draft"/);
    assert.doesNotMatch(read("asks/askPin.ts"), /batch_state === "draft"/);
  });

  test("the carry is untouched: it still reads every file not loaded itself (`pinCarries`)", () => {
    const carry = a.slice(a.indexOf("const carry = async"), a.indexOf("createEffect(", a.indexOf("const carry = async")));
    // Shape-agnostic: `files` may come straight from `await pinCarries(` or out of a `Promise.all` destructure.
    assert.match(carry, /pinCarries\(\s*pins\(\)\.map\(\(p\) => p\.deliverable\),\s*\(id\) => loaded\(\)\.get\(id\),\s*\(id\) => readStartFacts\(id, undefined, false\),?\s*\)/);
    assert.doesNotMatch(carry, /preloadedDrafts/);
  });
});
