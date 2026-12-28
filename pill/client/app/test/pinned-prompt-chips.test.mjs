// The pinned prompt and the Turn outline name each chip of a message as the message itself draws it, by its title or its
// name, never by the wire's form or an id (#78621): `userText.plainLinesOf` (its lines kept, where `plainOf` runs them
// together), `promptWords.createPromptReader` (what a message may carry, and what is kept of it) and
// `turnScrubberModel.firstWords` (the first line with words on it).

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadMany } from "./ts.mjs";

const J = JSON.stringify;
const at = (kind, n = 0) => `${kind}_01ARZ3NDEKTSV4RRFFQ69G5F${String(n).padStart(2, "0")}`;
const [U, S, P] = await loadMany(["attach/userText", "thread/turnScrubberModel", "thread/promptWords"]);

const me = (text, more = {}) => ({ kind: "me", key: "m1", text, from: { kind: "member", member: "mem_1" }, ...more });
/** What the capsule says of one message of the member's. */
const label = (text, titles = {}, more = {}) => S.firstWords(P.createPromptReader((i) => titles[i] ?? "").read(me(text, more), null).words);
/** Nothing of the wire's form, and no id of any kind. */
const clean = (s) => !/\[\[pill:|pill-(att|ref|file|vault):\/\/|\b[a-z]{2,5}_[0-9A-HJKMNP-TV-Z]{26}/.test(s);

test("each kind of chip is said by its title: the hub's link by its own words, the composer's token by what is known of it", async () => {
  const [I, M] = await loadMany(["attach/entityIds", "thread/composerModel"]);
  const kinds = Object.entries(I.PREFIX_KIND);
  assert.deepEqual(kinds.map(([, kind]) => kind).sort(), [...M.REF_KINDS].sort(), "every kind a message can name is here");
  for (const [prefix, kind] of kinds) {
    const i = at(prefix);
    assert.equal(label(`Check [${kind}: "Release board" (${i})](pill-ref://${kind}/${i}) before the release`), "Check Release board before the release", kind);
    assert.equal(label(`Check [[pill:ref:${kind}:${i}]] before the release`, { [i]: "Release board" }), "Check Release board before the release", kind);
    assert.equal(label(`Check ${i} and \`${i}\``, { [i]: "Release board" }), "Check Release board and Release board", kind);
    // Not known: the kind's own word, never an id; a bare one leaves nothing.
    const word = M.KIND_WORDS[kind];
    assert.ok(word, kind);
    assert.equal(label(`Check [[pill:ref:${kind}:${i}]] now`), `Check ${word} now`, kind);
    assert.equal(label(`Check [${kind}: "" (${i})](pill-ref://${kind}/${i}) now`), `Check ${word} now`, kind);
    assert.equal(label(`Check [${kind}: "" (${i})](pill-ref://${kind}/${i}) now`, { [i]: "Release board" }), "Check Release board now", kind);
    assert.equal(label(`Check ${i} now`), "Check now", kind);
  }
});

test("files, pictures, vault entries and long pastes by their names; one with only its id by what it is", () => {
  const ATT = at("att"), SHOT = "shot.png";
  assert.equal(label(`![${SHOT}](pill-att://${ATT})`), SHOT);
  assert.equal(label(`Fix [[pill:att:${ATT}:${SHOT}]] first`), `Fix ${SHOT} first`);
  assert.equal(label(`See [${ATT}](pill-att://${ATT})`), "See Attachment");
  assert.equal(label(`See ![${ATT}](pill-att://${ATT})`), "See Image");
  assert.equal(label("Open [file: foo.ts (/src/foo.ts)](pill-file://nod_1/src/foo.ts) please"), "Open foo.ts please");
  assert.equal(label("Open [[pill:file::/src/foo.ts]] please"), "Open foo.ts please");
  assert.equal(label("Use [vault: API Key](pill-vault://api-key) here"), "Use API Key here");
  assert.equal(label("Read [[pill:paste:sp_nothere]] first"), "Read Pasted text first");
});

test("titles with brackets, quotes and underscores read as they are", () => {
  const i = at("spg");
  assert.equal(label(`Check [view: \"Board \\[v2\\]\" (${i})](pill-ref://view/${i}) now`), "Check Board [v2] now");
  assert.equal(label(`Check [view: "Say \\"hi\\" a_b" (${i})](pill-ref://view/${i}) now`), 'Check Say "hi" a_b now');
  for (const title of ["[v2]", "a_b", "Plan (draft)", 'The "big" one'])
    assert.equal(label(`Check [[pill:ref:view:${i}]] now`, { [i]: title }), `Check ${title} now`);
  assert.equal(label(`Check [[pill:ref:view:${i}]] now`, { [i]: "Two\nlines" }), "Check Two lines now", "a name is one line");
});

test("the message's own lines stay: its first with words on it is the one said, its marks off", () => {
  const i = at("spg"), titles = { [i]: "Release board" };
  const chip = `[[pill:ref:view:${i}]]`;
  assert.equal(U.plainLinesOf(`First ${chip}\n\n- one\n- two`, (x) => titles[x]), "First Release board\n\n- one\n- two");
  assert.equal(label(`First line\nthen ${chip}`, titles), "First line");
  for (const mark of ["# ", "> ", "- ", "1. ", "\n\n## "]) assert.equal(label(`${mark}Check ${chip}\nMore`, titles), "Check Release board", J(mark));
  assert.equal(label("See [docs](https://example.com/a) and **this**"), "See docs and this");
  assert.equal(label("```js\nconst a = 1\n```"), "const a = 1");
  assert.equal(label(`\`\`\`js\nconst a = 1\n\`\`\`\nafter ${chip}`, titles), "const a = 1");
  assert.equal(label(`Look\n\`\`\`\n${chip}\n\`\`\``, titles), "Look");
  assert.equal(label(`${at("thr")}\nThe rest`), "The rest", "a line of nothing but an id nobody knows is passed over");
  // `plainOf`, one line, as it was.
  assert.equal(U.plainOf("a\n\n- b\n```\nc\n```"), "a - b c");
});

test("a message a channel or a contact brought in is its sender's words: nothing it names is looked up", () => {
  const i = at("spg");
  const asked = [];
  const reader = P.createPromptReader((x) => (asked.push(x), "Private title"));
  const text = `See [[pill:ref:view:${i}]], [view: "" (${i})](pill-ref://view/${i}) and ${i}`;
  for (const [k, more] of [["a", { via: "imessage" }], ["b", { from: { kind: "contact", contact: "ctc_1" } }], ["c", { from: { kind: "outside", name: "ci" } }], ["d", { from: "someone" }]]) {
    assert.equal(reader.read(me(text, { key: k, ...more }), null).words, text, k);
    assert.ok(!S.firstWords(reader.read(me(text, { key: k, ...more }), null).words).includes("Private title"));
  }
  assert.deepEqual(asked, []);
  // The same turn, by the member now: read anew, never what was kept of it.
  assert.equal(reader.read(me(`See [[pill:ref:view:${i}]]`, { key: "a", via: "imessage" }), null).words, `See [[pill:ref:view:${i}]]`);
  assert.equal(reader.read(me(`See [[pill:ref:view:${i}]]`, { key: "a" }), null).words, "See Private title");
});

test("a title that comes late is said once it is known; a message that names everything itself is read once", () => {
  const i = at("spg");
  let title = "", asks = 0;
  const reader = P.createPromptReader(() => (asks++, title));
  const turn = me(`Check [[pill:ref:view:${i}]] now`);
  assert.equal(reader.read(turn, null).words, "Check View now");
  title = "Release board";
  assert.equal(reader.read(turn, null).words, "Check Release board now");
  asks = 0;
  const named = me(`Check [view: "Release board" (${i})](pill-ref://view/${i}) now`, { key: "m2", files: [{}, {}] });
  for (let n = 0; n < 3; n++) assert.deepEqual(reader.read(named, null), { words: "Check Release board now", files: 2 });
  assert.equal(asks, 0);
  assert.ok(clean(reader.read(named, null).words));
});
