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
  assert.equal(plain("## Plan\n- [the page](https://x.dev) uses `a_b`\n```js\nno()\n```"), "Plan the page uses a_b");
  assert.equal(firstSentence("Uses v1.2 now. Then more."), "Uses v1.2 now.");
  assert.equal(firstSentence("no end mark"), "no end mark");
  assert.equal(titleOf({ title: "Sign in to `Antigravity Ultra` again" }), "Sign in to Antigravity Ultra again");
  assert.equal(titleOf({ title: "**Ship** `d0af229c` to [Redpill](https://releases.pill.dev/redpill)?" }), "Ship d0af229c to Redpill?");
  assert.equal(titleOf({ title: "2. Fix __init__.py" }), "2. Fix __init__.py", "a name keeps what is its own");
  assert.equal(titleOf({ title: "---" }), "---", "never nothing");
  assert.equal(gistOf(ask({ kind: "approve", does: "Restart the proxy" }, { title: "**Restart** the `proxy`" })), "", "the title said again, its marks aside");
});

test("an identifier keeps its underscores, and sums and sizes their marks; real emphasis still goes", () => {
  const asked = (context) => gistOf(ask({ kind: "text", question: "Approve it?" }, { brief: { context } }));
  const pr = "导出账单时，tax_rate 从 2 位小数改为 4 位。";
  assert.equal(plain(pr), pr);
  assert.equal(asked(pr), pr);
  assert.equal(asked("导出账单时，tax_rate 和 vat_rate 改为 4 位。"), "导出账单时，tax_rate 和 vat_rate 改为 4 位。");
  assert.equal(asked("导出账单时，`tax_rate` 改为 4 位。"), "导出账单时，tax_rate 改为 4 位。");
  assert.equal(plain("Takes **2 s**, _maybe_ ~~five~~ three, for foo_bar_baz"), "Takes 2 s, maybe five three, for foo_bar_baz");
  assert.equal(plain("2 * 3 rows in ~5 min"), "2 * 3 rows in ~5 min");
  for (const [spec, says] of [
    [{ kind: "approve", does: "Renames tax_rate to vat_rate." }, "Renames tax_rate to vat_rate."],
    [{ kind: "draft", recipient: "ops_team", text: "tax_rate is live" }, "To ops_team: tax_rate is live"],
    [{ kind: "secret", what: "The STRIPE_API_KEY" }, "The STRIPE_API_KEY"],
    [{ kind: "text", question: "Keep tax_rate?" }, "Keep tax_rate?"],
  ])
    assert.equal(gistOf(ask(spec)), says, spec.kind);
});

test("a fenced block is dropped, its neighbours kept apart; three ticks inside a line are code, and stay", () => {
  for (const [md, says] of [
    ["Before\n```js\nno()\n```\nAfter", "Before After"],
    ["Before\r\n```js\r\nno()\r\n```\r\nAfter", "Before After"],
    ["Before\n~~~ a `tick`\nno()\n```\nno()\n~~~\nAfter", "Before After"],
    ["Before\n````md\n```js\nno()\n```\n````  \nAfter", "Before After"],
    ["Before\n```\nno()\n``` js\n    ```\nno()", "Before"],
    ["*Before\n```\nno()\n```\nAfter*", "*Before After*"],
    ["> Before\n> ```\n> no()\n> ```\n> After", "Before After"],
    ["> ```\n> no()\nAfter", "After"],
    ["```\n> no()\n> ```\nno()\n```\nAfter", "After"],
    ["Set ```a_b``` first", "Set a_b first"],
    ["```a_b```\nthen this", "a_b then this"],
  ])
    assert.equal(plain(md), says, JSON.stringify(md));
});

test("a fence on a list item's own line is dropped, and closes at its item's indent", () => {
  assert.equal(plain("Please run:\n1. ```sh\n   pill restart\n   ```\n2. Reply when done."), "Please run: Reply when done.");
  for (const item of ["- ", "* ", "+ ", "1. ", "1) ", "10. ", "123456789. ", "-\t", "  - ", "    - ", "\t- ", "- - ", "1. - ", "> 1. ", "> > - "])
    for (const mark of ["```", "~~~", "````"]) {
      const quotes = /^(?:> )*/.exec(item)[0];
      const pad = quotes + item.slice(quotes.length).replace(/[^\t]/g, " ");
      const md = `Before\n${item}${mark}sh\n${pad}no()\n${pad}${mark}\n${quotes}- After`;
      assert.equal(plain(md), "Before After", JSON.stringify(md));
    }
  for (const [md, says] of [
    ["- ```sh\r\n  no()\r\n  ```\r\n- After", "After"],
    ["- ```sh\nno()\n```\nAfter", "After"],
    ["- ```sh\n  - ```\n  no()\n  ```\n- After", "After"],
    ["- ```a_b```\n- After", "a_b After"],
    ["1. ```a_b``` first\n2. After", "a_b first After"],
    ["-```sh\nAfter", "-```sh After"],
    ["1234567890. ```sh\nAfter", "1234567890. ```sh After"],
    ["> - ```sh\n>   no()\nAfter", "After"],
  ])
    assert.equal(plain(md), says, JSON.stringify(md));
  assert.equal(gistOf(ask({ kind: "approve", does: "1. ```sh\n   pill update\n   ```\n2. Then restarts every node." })), "Then restarts every node.");
});

test("a fence four columns in or more is dropped too, closed at most three further in; indented words stay", () => {
  for (const [md, says] of [
    ["- Run:\n    ```sh\n    cmd --x\n    ```\n- Then approve", "Run: Then approve"],
    ["- Run:\n\t```sh\n\tcmd --x\n\t```\n- Then approve", "Run: Then approve"],
    ["- Run:\n  \t```sh\n    cmd --x\n\t```\n- Then approve", "Run: Then approve"],
    ["- Run:\n    ~~~sh\n    cmd --x\n    ~~~\n- Then approve", "Run: Then approve"],
    ["- a\n  - Run:\n      ```sh\n      cmd --x\n      ```\n- Then approve", "a Run: Then approve"],
    ["- a\n    - Run:\n        ```sh\n        cmd --x\n        ```\n- Then approve", "a Run: Then approve"],
    ["> - Run:\n>     ```sh\n>     cmd --x\n>     ```\n> - Then approve", "Run: Then approve"],
    ["- Run:\n    ```a_b```\n- Then approve", "Run: a_b Then approve"],
    // Its closer: from the margin to three columns past its own, never further.
    ["    ```\n        ```\n    no()\n       ```\nAfter", "After"],
    ["    ```\n        ```\n    no()", ""],
    ["\t```\n\t\t```\n\tno()\n```\nAfter", "After"],
    ["- ```\n      ```\n  no()\n     ```\nAfter", "After"],
    ["- ```\n      ```\n  no()", ""],
    // A tab goes on to the next fourth column, not four further: this one stands at four.
    ["  \t```\n        ```\n    no()", ""],
    ["  \t```\n       ```\nAfter", "After"],
    ["- Run:\n    this first\n\n    then that", "Run: this first then that"],
  ])
    assert.equal(plain(md), says, JSON.stringify(md));
});

test("a fence left open on a list item's own line ends at the next item, not at a list in its code", () => {
  for (const [md, says] of [
    ["- ```sh\n  cmd\n- After", "After"],
    ["1. ```sh\n   cmd\n2. After", "After"],
    ["- ```sh\n  cmd\n- ```sh\n  cmd2\n  ```\n- After", "After"],
    ["- ```sh\n  cmd\n- ```sh\n  cmd2\n- After", "After"],
    ["1. - ```sh\n     cmd\n   - After", "After"],
    ["> - ```sh\n>   cmd\n> - After", "After"],
    ["- ```sh\n  cmd\n - After", "After"],
    ["- ```sh\n  - no()\n  1. no()\n  ```\n- After", "After"],
    ["- ```sh\n  - no()", ""],
    ["- ```sh\n-no()\n  ```\n- After", "After"],
    // One on no item's line: a list mark left of it is its code.
    ["  ```\n- code\n  ```\nAfter", "After"],
    ["```\n- code\n```\nAfter", "After"],
  ])
    assert.equal(plain(md), says, JSON.stringify(md));
});

test("a fence in a quote in a list is dropped, whichever mark is first, and ends with its quote", () => {
  for (const [md, says] of [
    ["- > ```sh\n  > cmd\n  > ```\n- After", "After"],
    ["- > ```sh\n  > cmd\n- After", "After"],
    ["- > ```sh\n  > cmd\n\nAfter", "After"],
    ["- > ```sh\n  > cmd\n- > ```sh\n  > cmd2\n  > ```\n- After", "After"],
    ["-\t> ```sh\n\t> cmd\n\t> ```\n- After", "After"],
    ["- >```sh\n  >cmd\n  >```\n- After", "After"],
    ["- >\t```sh\n  >\tcmd\n  >\t```\n- After", "After"],
    ["> - > ```sh\n>   > cmd\n>   > ```\n> - After", "After"],
    ["> - > ```sh\n>   > cmd\n> - After", "After"],
    ["- > - ```sh\n  >   cmd\n  > - After", "After"],
    ["- > > ```sh\n  > > cmd\n  > After", "After"],
    ["10. Note:\n    > ```sh\n    > cmd\n    > ```\n11. After", "Note: After"],
    ["- Note:\n\t> ```sh\n\t> cmd\n\t> ```\n- After", "Note: After"],
    ["10. Note:\n    > ```sh\n    > cmd\n11. After", "Note: After"],
    ["- > ```a_b```\n- After", "a_b After"],
    // More quote marks than its own, or one too far in, are not its quote's.
    ["- > ```sh\n  > > ```\n  > no()\n  > ```\n- After", "After"],
    ["> ```\n> no()\n    > Words\nAfter", "Words After"],
    // Columns count from the quote's words, and a list mark before the quote is not one in it.
    [">```\n>no()\n   >    ```\n>After", "After"],
    ["- >  ```sh\n  > - no()\n  >  ```\n- After", "After"],
  ])
    assert.equal(plain(md), says, JSON.stringify(md));
});

test("crafted lengths are read in one pass", () => {
  const n = 200_000;
  const started = performance.now();
  for (const md of ["- ".repeat(n / 2), "1. ".repeat(n / 3) + "```", " ".repeat(n) + "x", "\t".repeat(n) + "```", "`".repeat(n), "- ```\n".repeat(n / 6), "9".repeat(n)]) plain(md);
  for (const marks of ["- > ", "> - ", "> ", ">", ">\t- "]) for (const end of ["", "```", "```\nno()", `\`\`\`\n${marks.repeat(n / 8)}`]) plain(marks.repeat(n / marks.length) + end);
  assert.ok(performance.now() - started < 5000, "never quadratic");
});

test("words are read once: marks that code or a backslash kept are the asker's own", () => {
  const context = "Set `*raw*` first. Next sentence.";
  assert.equal(gistOf(ask({ kind: "text", question: "Ready?" }, { brief: { context } })), "Set *raw* first.");
  assert.equal(gistOf(ask({ kind: "approve", does: "Writes `**bold**` and \\*raw\\*" })), "Writes **bold** and *raw*");
  assert.equal(gistOf(ask({ kind: "text", question: "Keep `__all__`?" })), "Keep __all__?");
  assert.equal(gistOf(ask({ kind: "draft", recipient: "Jordan", text: "```\nno()\n```\nPlease run `*this*`." })), "To Jordan: Please run *this*.", "a draft that opens on code");
});
