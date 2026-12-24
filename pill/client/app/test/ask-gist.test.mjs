// What an ask's row says under its title (`asks/gist.ts`): what the answer it offers does, in the asker's own words, so
// Inbox, a project's overview and Home can be decided from the list. Pure: no page.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const { firstSentence, gistOf, plain, titleOf } = await load("asks/gist");
const ask = (spec, more = {}, part = {}) => ({ id: "ask_a", title: "Restart the proxy", state: "open", parts: [{ id: "p1", spec, ...part }], ...more });

test("each kind says what its answer does", () => {
  assert.equal(gistOf(ask({ kind: "approve", does: "Drops open connections for **2 s**." })), "Drops open connections for 2 s.");
  const options = [{ id: "a", label: "Split", consequence: "Two runs of `7`" }, { id: "b", label: "Wait", consequence: "Nothing runs tonight" }];
  assert.equal(gistOf(ask({ kind: "choice", question: "How?", options }, {}, { recommended: "a" })), "Two runs of 7", "the recommended option's");
  assert.equal(gistOf(ask({ kind: "draft", recipient: "Jordan", text: "Rolling back at 18:00" })), "To Jordan: Rolling back at 18:00");
  assert.equal(gistOf(ask({ kind: "spend", amount: "12.00", currency: "USD", vendor: "Fly" }), (n, c) => `${c} ${n}`), "USD 12.00 to Fly");
  assert.equal(gistOf(ask({ kind: "secret", what: "The staging key" })), "The staging key");
});

test("with nothing of its own to say: the first sentence of its context, else its question; never its title again", () => {
  const plainAsk = { kind: "text", question: "Which day suits you?" };
  assert.equal(gistOf(ask(plainAsk, { brief: { context: "The venue holds **two** dates. Both are free." } })), "The venue holds two dates.");
  assert.equal(gistOf(ask(plainAsk)), "Which day suits you?");
  assert.equal(gistOf(ask({ kind: "approve", does: "restart the proxy." })), "", "the title in other marks");
  assert.equal(gistOf(ask({ kind: "approve", does: "x".repeat(400) })).length, 180, "cut before its row cuts it");
});

test("markdown reads as words, a sentence ends where the next begins, and a title loses its code ticks", () => {
  assert.equal(plain("## Plan\n- [the page](https://x.dev) uses `a_b`\n```js\nno()\n```"), "Plan the page uses ab");
  assert.equal(firstSentence("Uses v1.2 now. Then more."), "Uses v1.2 now.");
  assert.equal(firstSentence("no end mark"), "no end mark");
  assert.equal(titleOf({ title: "Sign in to `Antigravity Ultra` again" }), "Sign in to Antigravity Ultra again");
  assert.equal(titleOf({ title: "**Ship** `d0af229c` to [Redpill](https://releases.pill.dev/redpill)?" }), "Ship d0af229c to Redpill?");
  assert.equal(titleOf({ title: "2. Fix __init__.py" }), "2. Fix __init__.py", "a name keeps what is its own");
  assert.equal(titleOf({ title: "---" }), "---", "never nothing");
  assert.equal(gistOf(ask({ kind: "approve", does: "Restart the proxy" }, { title: "**Restart** the `proxy`" })), "", "the title said again, its marks aside");
});
