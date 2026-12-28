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
  assert.equal(gistOf(ask({ kind: "card_save", card: "TRAVEL_CARD", vendor: "Fly", purpose: "Later bills" })), "Save card on file with Fly");
});

test("a spend approved in Link says what it is for: its title has the amount and the payee already", () => {
  const sum = (n, c) => `${c} ${n}`;
  const link = { kind: "spend", integration_id: "stripe-link", spend_request_id: "lsrq_4Tt6Example", amount: 8600, currency: "USD", vendor: "Lakeside Print", item: "Forty badges" };
  const titled = { title: "Pay 86.00 USD to Lakeside Print" };
  assert.equal(gistOf(ask(link, titled), sum), "Forty badges");
  // No words were given: the hub names the request by its id, which nobody reads.
  assert.equal(gistOf(ask({ ...link, item: "Stripe Link spend request lsrq_4Tt6Example" }, titled), sum), "USD 8600 to Lakeside Print");
  assert.equal(gistOf(ask({ ...link, item: "" }, titled), sum), "USD 8600 to Lakeside Print");
  // Changed while it waits (`spend-request update --amount`): the title keeps the old amount, so the row says the new one.
  const said = (n, c) => `${(n / 100).toFixed(2)} ${c}`;
  assert.equal(gistOf(ask({ ...link, amount: 86000 }, titled), said), "860.00 USD to Lakeside Print");
  assert.equal(gistOf(ask({ ...link, currency: "EUR" }, titled), said), "86.00 EUR to Lakeside Print");
  assert.equal(gistOf(ask({ ...link, vendor: "Quayside Signs" }, titled), said), "86.00 USD to Quayside Signs");
  assert.equal(gistOf(ask(link, { title: "Pay 186.00 USD to Lakeside Print" }), said), "86.00 USD to Lakeside Print", "never by the end of another amount");
  assert.equal(gistOf(ask(link, { title: "Pay 86.00 USD to Lakeside Printers" }), said), "86.00 USD to Lakeside Print");
  // Any other spend's title is its asker's own: how much and to whom stays.
  assert.equal(gistOf(ask({ kind: "spend", amount: 8600, currency: "USD", vendor: "Lakeside Print", item: "Forty badges" }, titled), sum), "USD 8600 to Lakeside Print");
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
