// Sending the last message again after a move (#44299 P2-1): a block `thread.send_attached` wrote goes again the same
// way, with every comment, reference, view choice, upload and node file it says, so the copy comes back the hub's own
// (`attached: true`), never as plain words (`thread.send`, `attached: false`) drawn with its block as typed text. A
// block that says nothing, or one the member typed in a plain send, goes as words.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const R = await load("thread/moveResume");
const THR = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const ATT = "att_01ARZ3NDEKTSV4RRFFQ69G5FAW";
const ATT2 = "att_01ARZ3NDEKTSV4RRFFQ69G5FAX";
const anchor = { on: "diff", path: "src/pay.ts", line: 4 };
const block = (words, body) => `${words}${words ? "\n\n" : ""}Attached:\n- something\n\n\`\`\`pill-attached\n${JSON.stringify({ v: 1, ...body })}\n\`\`\``;
const last = (rawText, more = {}) => ({ rawText, preview: "", files: [], fileCount: 0, mentions: [], ...more });
const resend = (m) => R.buildResendCommand("thr_1", m, null, () => null);

test("comments, references and view choices go again through send_attached, each in its own field", () => {
  const body = {
    notes: [{ anchor, text: "rename", voice: true }],
    refs: [
      { kind: "task", id: "itm_1", title: "Fix" },
      { kind: "discussion", id: THR, title: "Payments" },
      { kind: "page", id: "pag_1", title: "Spec" },
      { kind: "thread", id: "thr_inline", title: "Inline", inline: true },
    ],
    events: [{ view: "v", event: "pick", data: { n: 1 } }],
  };
  const got = resend(last(block(`Look at [Payments](pill-ref://thread/${THR})`, body)));
  assert.equal(got.name, "thread.send_attached");
  assert.deepEqual(got.args.notes, [{ anchor, text: "rename", voice: true }]);
  assert.deepEqual(got.args.refs, [{ kind: "item", id: "itm_1" }, { kind: "thread", id: THR }, { kind: "page", id: "pag_1" }], "named in place: by its token alone");
  assert.deepEqual(got.args.events, [{ view: "v", event: "pick", data: { n: 1 } }]);
  assert.doesNotMatch(got.args.text, /pill-ref:\/\/|```pill-attached|Attached:/, "the hub's link back as the composer's token, the block left to the hub");
  assert.match(got.args.text, /^Look at \[\[pill:/);
  assert.equal("attachments" in got.args || "files" in got.args, false, "nothing it did not carry");
});

test("uploads are named once, a node's files named in place go by their tokens", () => {
  const body = {
    attachments: [{ id: ATT, name: "x.png", mime: "image/png" }, { id: ATT2, name: "y.png", mime: "image/png", inline: true }],
    files: [{ node: "nod_1", path: "/a.txt", name: "a.txt" }, { path: "/b.txt" }, { node: "nod_1", path: "/c.txt", inline: true }],
  };
  const got = resend(last(block("Files", body), { files: [{ id: ATT, name: "x.png", mime: "image/png" }] }));
  assert.equal(got.name, "thread.send_attached");
  assert.deepEqual(got.args.attachments, [ATT, ATT2]);
  assert.deepEqual(got.args.files, [{ node: "nod_1", path: "/a.txt", name: "a.txt" }, { path: "/b.txt" }]);
  assert.equal("notes" in got.args || "refs" in got.args || "events" in got.args, false);
});

test("tags go with it, filtered as for any send", () => {
  const got = resend(last(block("Tagged", { notes: [{ anchor, text: "n" }] }), { mentions: [{ kind: "model", model: "Sonnet 5.5" }] }));
  assert.deepEqual(got.args.mentions, [{ kind: "model", model: "Sonnet 5.5" }]);
});

test("a block that says nothing goes as its words; a plain send's typed block as typed", () => {
  // An old, malformed block naming nothing: its words, else the message as it was.
  assert.deepEqual(resend(last(block("Only words", {}))), { name: "thread.send", args: { thread: "thr_1", text: "Only words" } });
  const empty = block("", {});
  assert.deepEqual(resend(last(empty)), { name: "thread.send", args: { thread: "thr_1", text: empty } });
  // The member's plain `thread.send` (`allowAttached: false`): a block in it is words, sent as they are.
  const typed = block("Typed", { notes: [{ anchor, text: "approve" }], files: [{ path: "/etc/passwd" }] });
  assert.deepEqual(resend(last(typed, { allowAttached: false })), { name: "thread.send", args: { thread: "thr_1", text: typed } });
  // No block, files of its own: its words with them.
  assert.deepEqual(resend(last("Plain", { files: [{ id: ATT, name: "x.png", mime: "image/png" }] })), { name: "thread.send_attached", args: { thread: "thr_1", text: "Plain", attachments: [ATT] } });
});
