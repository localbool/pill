// Asks and notices on a hub that offers their second layout (`asks_notices_ux_v2`) and on one that does not, against a
// real hub. Not offered, the files stand under each other, a thread's card asks every question whole and leaves once it is
// answered, nothing is read for it, and a notice is answered through Comment, in its page and in its sheet. On both, what
// is always on: a spend's amount on its card, the answers at an ask's head, one Send that says whose answers they are.
// Offered: the sheet's reply line (its Send, Dismiss stepping back, a file pinned under it, words the hub refused), and
// what a thread of many decided asks reads of the hub.
//
//   CHROME=… node --test test/asks-notices-gate.test.mjs   (needs pill/target/release/pill-hub and a vite build)

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { HOVER_FLAGS, openApp } from "./browser.mjs";
import { HUB, cmd, hubRead, rows } from "./deliverables-seed.mjs";
import { askOf, madeId } from "./asks-interactive-world.mjs";
import { asEnglish } from "./i18n-english.mjs";
import { pictures, seedWorld } from "./asks-notices-world.mjs";

const live = !!process.env.CHROME && existsSync(HUB);
const skip = !live && "needs CHROME and a built pill-hub";
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ID = "asks_notices_ux_v2";
/** Everything else a Redpill hub offers, with the layout or without it: what differs is its own. */
const HUBS = [
  { name: "not offered", on: false, features: `redpill,-${ID}` },
  { name: "offered", on: true, features: "redpill" },
];

async function appOn(t, features, opts) {
  const had = process.env.PILL_DEMO_HUB_ENV;
  process.env.PILL_HUB_BIN = HUB;
  process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: features });
  try {
    return await openApp({ quiet: true, listen: true, chrome: HOVER_FLAGS, room: 64, ...opts, signal: t.signal });
  } finally {
    if (had === undefined) delete process.env.PILL_DEMO_HUB_ENV;
    else process.env.PILL_DEMO_HUB_ENV = had;
  }
}
const noErrors = (app) =>
  assert.deepEqual(app.said.filter((s) => (s.level === "error" && !s.text.startsWith("[network]")) || /PRIMITIVE_IN_EFFECT_CALLBACK|CLEANUP_IN_FORBIDDEN_SCOPE/.test(s.text)).map((s) => s.text.slice(0, 300)), [], "no errors on the console");
const kept = async (what, get) => {
  for (let i = 0; i < 100; i++) {
    const v = get();
    if (v) return v;
    await sleep(150);
  }
  assert.fail(`not kept: ${what}`);
};
/** Whether the hub keeps `words` as said in `thread`: in its record, or waiting its turn behind one that runs. */
const inThread = (hub, thread, words) => hubRead(hub, "thread.find", { thread, query: words }).hits.some((h) => h.message_kind === "message") || (rows(hub, "thread").find((t) => t.id === thread)?.queued ?? []).some((q) => String(q?.text ?? "").includes(words));
const view = (id) => `document.querySelector(${J(`.main.akv:is([data-ask="${id}"],[data-notice="${id}"])`)})`;
const card = (title) => `[...document.querySelectorAll('.th article.ask')].find((c) => c.getAttribute('aria-label') === ${J(title)})`;
const button = (scope, words) => `[...(${scope}?.querySelectorAll('button') ?? [])].find((b) => b.getClientRects().length && b.textContent.trim() === ${J(words)})`;
const source = (path) => readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../src", path), "utf8");

test("short figures are said once: in the row under Why, whatever its context says, and never dropped by the backing", () => {
  const ledger = asEnglish(source("asks/Ledger.tsx"));
  assert.match(ledger, /<Show when=\{isKeyFigures\(figures\(\) \?\? \[\]\)\}>\{row\("Measured", <KeyFigures /);
  assert.match(ledger, /const figures = \(\) => \(\(all\) => \(isKeyFigures\(all\) \? \[\] : all\)\)/);
});

/** Every read the page asks of the hub, by name, with what for; how many of the asks' records are out at once. */
const COUNT = `(() => {
  const p = __pill.the(), read = p.read.bind(p);
  window.__reads = []; window.__out = 0; window.__most = 0;
  p.read = (name, args) => {
    window.__reads.push([name, args]);
    const got = read(name, args);
    if (name !== 'record.rows' || args?.collection !== 'asks') return got;
    window.__most = Math.max(window.__most, ++window.__out);
    const done = () => void window.__out--;
    got.then(done, done);
    return got;
  };
  return true;
})()`;
const askReads = `window.__reads.filter(([n, a]) => n === 'record.rows' && a?.collection === 'asks').map(([, a]) => a.id)`;

for (const h of HUBS) {
  test(`asks and notices, their second layout ${h.name}`, { skip, timeout: 420_000 }, async (t) => {
    const app = await appOn(t, h.features, { width: 1440, height: 900 });
    try {
      const w = seedWorld(app.hub, pictures());
      assert.deepEqual(w.log, [], "the world is whole");
      await app.until("__pill.the().status.caughtUp === true", 30_000);
      assert.equal(await app.run(`__pill.the().status.features.includes('feat:${ID}')`), h.on, "the hub's word");
      const go = (screen) => app.run(`(__pill.go(${J({ project: w.project, screen })}), true)`);
      const click = async (el) => {
        await app.until(`!!${el} && !${el}.disabled`, 15_000);
        await app.run(`(${el}.click(), true)`);
      };
      const shownFiles = (id) => `[...${view(id)}.querySelectorAll('.akpin .akp-slot')].filter((s) => getComputedStyle(s).visibility !== 'hidden').length`;
      await app.run(COUNT);

      await t.test("a spend's card says the amount, over the button that spends it", async () => {
        await go({ kind: "thread", id: w.spend.thread });
        await app.until(`!!${card(w.spend.title)}?.querySelector('.amn-a')`, 20_000);
        const at = await app.run(`(() => { const c = ${card(w.spend.title)}, a = c.querySelector('.amn-a > b'), b = [...c.querySelectorAll('.acts button')].find((x) => /^Approve/.test(x.textContent.trim())); return { amount: a.textContent.trim(), size: parseFloat(getComputedStyle(a).fontSize), seen: a.getClientRects().length > 0, over: a.getBoundingClientRect().bottom <= b.getBoundingClientRect().top, to: c.querySelector('.amn-t').textContent, item: c.querySelector('.amn-i').textContent }; })()`);
        assert.deepEqual(at, { amount: "€1,840.00", size: 24, seen: true, over: true, to: "Northlight Studio", item: "Twelve product photos, 24-month licence" });
      });

      await t.test(h.on ? "a card of several questions is their answers, one Send, and a receipt" : "a card asks each question whole, and leaves once they are answered", async () => {
        await go({ kind: "thread", id: w.two.thread });
        const c = card(w.two.title);
        await app.until(`!!${c}`, 20_000);
        assert.deepEqual(await app.run(`[${c}.querySelectorAll('.agl-r').length, ${c}.querySelectorAll('fieldset.aop').length]`), h.on ? [2, 0] : [0, 2]);
        if (h.on) await click(button(c, "Send 2 recommended"));
        else
          for (const part of ["len", "ship"]) {
            await click(button(c, "Choose"));
            await kept(part, () => rows(app.hub, "ask").find((a) => a.id === w.two.id)?.parts.find((p) => p.id === part)?.answer);
          }
        const a = await kept("both answers", () => ((r) => (r?.state === "answered" ? r : null))(rows(app.hub, "ask").find((x) => x.id === w.two.id)));
        assert.deepEqual(a.parts.map((p) => p.answer.value.options), [["ten"], ["free"]], "the same answers, either way");
        await app.until(`!${c}`, 15_000);
        if (h.on) {
          await app.until(`document.querySelectorAll('.th .arc').length === 1`, 15_000);
          assert.match(await app.run(`document.querySelector('.th .arc').textContent`), /Ten days.*Free over €50/);
          await click(`document.querySelector('.th .arc')`);
          await app.until(`!!${view(w.two.id)}?.querySelector('.akl-gl .agl-r[data-state="answered"]')`, 15_000);
        } else {
          await sleep(1500);
          assert.deepEqual(await app.run(`[document.querySelectorAll('.th .arc, .th .arc-at').length, ${askReads}.length]`), [0, 0], "no receipt, and nothing read for one");
          assert.equal(await app.run(`[...document.querySelectorAll('.th .mc-ask')].filter((e) => e.getClientRects().length).length`), 0, "nothing left in its place");
        }
      });

      await t.test(h.on ? "a card names the files it is about, and opens at the one pressed" : "a card names no file", async () => {
        await go({ kind: "thread", id: w.big.thread });
        const c = card(w.big.title);
        await app.until(`!!${c}`, 20_000);
        if (!h.on) {
          await sleep(800);
          assert.equal(await app.run(`${c}.querySelectorAll('.afl, .agl').length`), 0);
          return;
        }
        await app.until(`${c}.querySelectorAll('.afl-f').length === 2`, 15_000);
        await click(`[...${c}.querySelectorAll('.afl-f')].find((b) => b.title === 'Rollout plan.md')`);
        await app.until(`${view(w.big.id)}?.querySelector('.aft-t[aria-selected="true"]')?.title === 'Rollout plan.md'`, 20_000);
        assert.equal(await app.run(`${view(w.big.id)}.hasAttribute('data-single-expand')`), true, "expanded");
      });

      await t.test(h.on ? "an ask's files are in tabs, beside the decision once expanded" : "an ask's files stand under each other, expanded too", async () => {
        await go({ kind: "needs" });
        const face = `document.querySelector('.main.akn li[data-ask-id="${w.big.id}"] > .ar')`;
        await click(face);
        const v = view(w.big.id);
        await app.until(`${v}?.querySelectorAll('.akpin .akp-slot').length === 2 && ${v}.querySelectorAll('.akl .agl-r').length === 4`, 30_000);
        assert.equal(await app.run(`${v}.querySelector('.akb .btn.pri').textContent.trim()`), "Send 3 recommended", "whose answers they are, on either");
        assert.deepEqual(await app.run(`[${v}.querySelectorAll('[role="tab"]').length, ${v}.querySelectorAll('[role="tabpanel"]').length, ${shownFiles(w.big.id)}]`), h.on ? [2, 2, 1] : [0, 0, 2]);
        if (h.on) {
          const [picked, other] = await app.run(`['true', 'false'].map((on) => getComputedStyle(${v}.querySelector('.aft-t[aria-selected="' + on + '"]')).color)`);
          assert.notEqual(other, picked, "a tab not picked reads quieter than the one that is");
        }
        // The bar's chips stand down while the answers are read at the head, and are back once they are scrolled past.
        const chips = `[...${v}.querySelectorAll('.akb-rb > .akb-i')].some((c) => c.getClientRects().length > 0)`;
        await app.until(`!${chips}`, 5_000);
        await app.run(`(${v}.querySelector('.akv-parts > :last-child').scrollIntoView({ block: 'center' }), true)`);
        await app.until(chips, 5_000);
        await click(`${v}.querySelector('.akv-exp')`);
        await app.until(`${v}?.hasAttribute('data-single-expand')`, 5_000);
        await sleep(500);
        const at = await app.run(`(() => { const v = ${v}, f = v.querySelector('.akpin').getBoundingClientRect(), q = v.querySelector('.akv-parts').getBoundingClientRect(); return { stage: v.hasAttribute('data-stage'), beside: f.right <= q.left, over: f.bottom <= q.top, wide: document.documentElement.scrollWidth > innerWidth }; })()`);
        assert.deepEqual(at, { stage: h.on, beside: h.on, over: !h.on, wide: false });
      });

      const raise = (body, thread) => askOf(cmd(app.hub, "ask.raise", { thread, context: "It goes out on Friday.", ...body }, thread)).id;
      const threadOf = (title) => madeId(cmd(app.hub, "thread.create", { project: w.project, title, harness: "claude-code" }));
      const answersOf = (id) => ((r) => (r?.state === "answered" ? r.parts.map((p) => p.answer.value) : null))(rows(app.hub, "ask").find((a) => a.id === id));

      await t.test("what the asker filled in is said as theirs, by the words that are sent, until the member changes it", async () => {
        const thread = threadOf("Spring letter");
        const letter = `Hello from Atlas Store. ${"The spring range is here, and it ships from Monday. ".repeat(6)}`.trim();
        const title = "Settle the spring letter";
        const id = raise({ title, parts: [
          { id: "when", kind: "choice", question: "When does it go out?", options: [{ id: "fri", label: "On Friday", consequence: "With the range." }, { id: "mon", label: "On Monday", consequence: "After it." }], recommended: "fri" },
          { id: "who", kind: "model", question: "Which model writes the replies?", suggested: { model: "claude-opus-5-6", effort: "high" } },
          { id: "body", kind: "text", question: "What does it say?", initial: letter },
        ] }, thread);
        const says = (scope) => app.run(`[...${scope}.querySelectorAll('.agl-r')].map((r) => [r.dataset.state, r.querySelector('.agl-a').textContent])`);
        await go({ kind: "needs", ask: id });
        const v = view(id);
        await app.until(`${v}?.querySelectorAll('.agl-r').length === 3 && !!${v}.querySelector('.akb .btn.pri')`, 20_000);
        const read = await says(v);
        assert.deepEqual(read.map(([s]) => s), ["recommended", "recommended", "recommended"], J(read));
        assert.equal(read[1][1], "claude-opus-5-6, high");
        assert.ok(read[2][1].length <= 120 && read[2][1].endsWith("…") && letter.startsWith(read[2][1].slice(0, -1)), `a letter on one line: ${read[2][1]}`);
        assert.equal(await app.run(`${v}.querySelector('.akb .btn.pri').textContent.trim()`), "Send 3 recommended");
        if (!h.on) return;
        await go({ kind: "thread", id: thread });
        const c = card(title);
        await app.until(`${c}?.querySelectorAll('.agl-r').length === 3`, 20_000);
        assert.deepEqual(await says(c), read, "the card says what the page says");
        await click(button(c, "Send 3 recommended"));
        const sent = await kept("the three", () => answersOf(id));
        assert.deepEqual(sent[0].options, ["fri"]);
        assert.equal([sent[1].model.model, sent[1].model.effort].join(", "), read[1][1], "the model sent is the one its row named");
        assert.equal(sent[2].text, letter, "sent whole");
      });

      await t.test("a refund's and an invoice's card say the amount over Approve, each line once, and nothing a line says is left out", async () => {
        const thread = threadOf("Refunds and bills");
        const bill = (title, more) => (raise({ title, parts: [{ id: "pay", kind: "preflight_approval", category: "finance", integration_id: "stripe", outward_kind: "payment", undo: "Charge again.", ...more }] }, thread), title);
        const refund = bill("Refund the Linden order", { action: "Refund charge", target: "Linden Stores", line_items: [{ description: "Linen throw", amount: 6400 }], totals: { currency: "EUR", total: 6400 } });
        const invoice = bill("Send the Alder invoice", { action: "Send invoice", target: "Alder Studio", line_items: [{ description: "Shelving", amount: 40000 }, { description: "Delivery", amount: 5000 }], totals: { currency: "EUR", subtotal: 45000, tax: 9000, total: 54000 } });
        const account = bill("Pay the hosting bill", { action: "Pay bill", target: "Birch Hosting", line_items: [{ description: "Hosting, March", account: "6100", amount: 18000 }], totals: { currency: "EUR", total: 18000 } });
        const reduced = bill("Refund part of the Maple order", { action: "Refund charge", target: "Maple House", line_items: [{ description: "Stoneware mugs", amount: 9000 }], totals: { currency: "EUR", subtotal: 10000, total: 9000 } });
        await go({ kind: "thread", id: thread });
        const read = async (title) => {
          const c = card(title);
          await app.until(`!!${c}?.querySelector('.amn-a > b') && !!${button(c, "Approve")}`, 20_000);
          return app.run(`(() => {
            const c = ${c}, a = c.querySelector('.amn-a > b'), b = ${button(c, "Approve")};
            return { amount: a.textContent.trim(), over: a.getBoundingClientRect().bottom <= b.getBoundingClientRect().top, lines: [...c.querySelectorAll('.nip-led-r:not(.nip-led-hd, .nip-led-t) .nip-led-d')].map((e) => [...e.children].map((x) => x.textContent.trim()).filter(Boolean).join(' ')), sums: [...c.querySelectorAll('.nip-led-t .nip-led-d')].map((e) => e.textContent.trim()), facts: [...c.querySelectorAll('.nip-kv dt')].map((e) => e.textContent.trim()) };
          })()`);
        };
        const at = { over: true };
        assert.deepEqual(await read(refund), { ...at, amount: "€64.00", lines: [], sums: [], facts: ["For", "Undo"] });
        assert.deepEqual(await read(invoice), { ...at, amount: "€540.00", lines: ["Shelving", "Delivery"], sums: ["Subtotal", "Tax", "Total"], facts: ["Undo"] });
        assert.deepEqual(await read(account), { ...at, amount: "€180.00", lines: ["Hosting, March 6100"], sums: ["Total"], facts: ["Undo"] }, "its account is said");
        assert.deepEqual(await read(reduced), { ...at, amount: "€90.00", lines: ["Stoneware mugs"], sums: ["Subtotal", "Total"], facts: ["Undo"] }, "a subtotal that differs is said");
      });

      if (h.on)
        await t.test("an answer taken back and given again elsewhere: the thread's receipt says the last one", async () => {
          const thread = threadOf("Box sizes");
          const title = "Pick the box size";
          const id = raise({ title, parts: [{ id: "box", kind: "choice", question: "Which box?", options: [{ id: "s", label: "Small box", consequence: "One set." }, { id: "m", label: "Medium box", consequence: "Two sets." }], recommended: "s" }] }, thread);
          const give = (option) => cmd(app.hub, "ask.answer", { ask: id, part: "box", value: { kind: "chosen", options: [option] } });
          const receipt = `[...document.querySelectorAll('.th .arc')].map((r) => r.textContent).join()`;
          await go({ kind: "thread", id: thread });
          await app.until(`!!${card(title)}`, 20_000);
          give("s");
          await app.until(`/Small box/.test(${receipt})`, 20_000);
          cmd(app.hub, "ask.take_back", { ask: id, part: "box" });
          await app.until(`!!${card(title)} && !document.querySelector('.th .arc')`, 20_000);
          give("m");
          await app.until(`/box/.test(${receipt})`, 20_000);
          assert.match(await app.run(receipt), /Medium box/, "never the answer taken back, read less than a minute ago");
        });

      await t.test("an ask dismissed unanswered is never said to be decided", async () => {
        const title = "Name the spring range";
        const q = (id) => ({ id, kind: "choice", question: `Name ${id}?`, options: [{ id: "a", label: "Tide", consequence: "Short." }, { id: "b", label: "Harbour", consequence: "Longer." }], recommended: "a" });
        const { id } = askOf(cmd(app.hub, "ask.raise", { thread: w.two.thread, title, context: "The labels go to print on Friday.", parts: [q("one"), q("two")] }, w.two.thread));
        cmd(app.hub, "ask.withdraw", { ask: id, note: "Not this year." });
        await go({ kind: "needs", ask: id });
        await app.until(`${view(id)}?.querySelectorAll('.agl-r[data-state="none"]').length === 2`, 20_000);
        assert.equal(await app.run(`${view(id)}.querySelector('.akl-gl > dt').textContent.trim()`), "2 questions");
        // One answered is: before everything else.
        await go({ kind: "needs", ask: w.decided.id });
        await app.until(`${view(w.decided.id)}?.querySelector('.akl > :first-child > dt')?.textContent.trim() === 'Decided'`, 20_000);
      });

      await t.test(h.on ? "a notice's files are in tabs, with Expand and a reply line" : "a notice's files stand under each other, with Comment and no Expand", async () => {
        await go({ kind: "needs" });
        await click(`document.querySelector('.main.akn li[data-notice-id="${w.rich.id}"] > .akno-face')`);
        const v = view(w.rich.id);
        await app.until(`${v}?.querySelectorAll('.akpin .akp-slot').length === 3 && !!${button(v, "Dismiss")}`, 30_000);
        assert.deepEqual(await app.run(`[${v}.querySelectorAll('.aft-t').length, ${shownFiles(w.rich.id)}, !!${v}.querySelector('.akv-exp'), !!${v}.querySelector('.akn-foot .nc-line'), !!${button(`${v}.querySelector('.akn-foot')`, "Comment")}]`), h.on ? [3, 1, true, true, false] : [0, 3, false, false, true]);
        if (h.on) return;
        await click(button(`${v}.querySelector('.akn-foot')`, "Comment"));
        await app.until(`document.activeElement?.matches('.akn-foot > .nc-box .nc-input')`, 5_000);
        const box = await app.run(`(() => { const f = ${v}.querySelector('.akn-foot > .nc-box').getBoundingClientRect(), a = ${v}.querySelector('.akn-foot > .akn-actions').getBoundingClientRect(); return f.bottom <= a.top && f.width > 400; })()`);
        assert.ok(box, "its field over the actions, the foot's own width");
        await app.send("Input.insertText", { text: "Split the phone orders out next time." });
        await click(button(`${v}.querySelector('.akn-foot')`, "Send"));
        await app.until(`!${v}.querySelector('.nc-box')`, 10_000);
        await go({ kind: "thread", id: w.rich.thread });
        // Said there, or waiting its turn behind the answers this thread was just given.
        await app.until(`/Split the phone orders out next time\\./.test(document.querySelector('.th')?.textContent ?? '')`, 30_000);
      });
      noErrors(app);
    } finally {
      await app.close();
    }
  });
}

// The page's own send, held: a `thread.send` never leaves once `__holdSend` is set, and `__refuse()` answers it as the hub
// refusing it.
const HOLD = `(() => {
  const p = __pill.the(), send = p.send.bind(p);
  window.__holdSend = false; window.__refuse = null;
  p.send = (name, args, opts) => (name === "thread.send" && window.__holdSend ? { id: "held", answer: new Promise((r) => (window.__refuse = () => (r({ id: "held", ok: false, reason: "the thread was archived" }), true))) } : send(name, args, opts));
  return true;
})()`;
for (const h of HUBS)
  for (const d of [
    { name: "a narrow window", width: 1200, height: 900, touch: false },
    { name: "a phone", width: 390, height: 844, touch: true },
  ]) {
    test(`a plain notice's sheet on ${d.name}, its reply line ${h.name}`, { skip, timeout: 240_000 }, async (t) => {
      const app = await appOn(t, h.features, { width: d.width, height: d.height });
      try {
        if (d.touch) {
          await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
          await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
          await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 0, mobile: true });
        }
        const project = madeId(cmd(app.hub, "project.create", { name: "Reply lines" }));
        const thread = madeId(cmd(app.hub, "thread.create", { project, title: "Search rebuild", harness: "claude-code" }));
        const post = (text) => {
          cmd(app.hub, "notice.post", { project, thread, text, key: `an-${text.length}-${text.slice(0, 12)}` }, thread);
          return rows(app.hub, "notice").find((n) => n.text === text).id;
        };
        const first = post("Search is back to normal\n\nThe rebuild finished at 22:41.");
        const face = (id) => (d.touch ? `document.querySelector('.main.mbi li[data-notice-id="${id}"] > .mbi-face')` : `document.querySelector('.main.akn li[data-notice-id="${id}"] > .akno-face')`);
        const S = "document.querySelector('.u-sheet.mbi-sheet')";
        const LINE = `${S}?.querySelector('.u-sheet-f > .nc-line textarea')`;
        const words = () => app.run(`[...${S}.querySelectorAll('.u-sheet-f button')].filter((b) => b.getClientRects().length).map((b) => (b.getAttribute('aria-label') || b.textContent.trim()) + (b.classList.contains('pri') ? '*' : ''))`);
        const inbox = async () => {
          await app.run(`(__pill.go(${J({ project, screen: { kind: "needs" } })}), true)`);
          if (!d.touch) return;
          await app.until(`!!document.querySelector('.main.mbi #mbi-tab-notices')`, 20_000);
          await app.run(`(document.querySelector('.main.mbi #mbi-tab-notices').click(), true)`);
        };
        const open = async (id) => {
          await app.until(`!!${face(id)}`, 20_000);
          await app.run(`(${face(id)}.click(), true)`);
          await app.until(`!!${S} && ${S}.getAnimations({ subtree: true }).every((a) => a.playState !== 'running')`, 10_000);
        };
        const type = async (text) => {
          await app.run(`(${LINE}.focus(), true)`);
          await app.send("Input.insertText", { text });
          await app.until(`${LINE}.value === ${J(text)}`, 5_000);
        };
        const escape = async () => {
          for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
        };
        await inbox();
        await open(first);

        if (!h.on) {
          assert.deepEqual(await words(), ["Open thread", "Comment", "Dismiss*"]);
          assert.equal(await app.run(`!!${S}.querySelector('.nc-line')`), false);
          await app.run(`(${button(S, "Comment")}.click(), true)`);
          await app.until(`document.activeElement?.matches('.u-sheet-b .nc-box:not(.nc-line) .nc-input')`, 5_000);
          await app.send("Input.insertText", { text: "Thanks." });
          await app.run(`(${button(S, "Send")}.click(), true)`);
          await app.until(`!${S}.querySelector('.nc-box') && !!${button(S, "Comment")}`, 10_000);
          // The thread that posted the notice has it, as its hub keeps it.
          await kept("the comment", () => inThread(app.hub, thread, "Thanks."));
          noErrors(app);
          return;
        }

        // There from the start, never taking the keyboard: nothing to press for it, and no Send before there are words.
        assert.deepEqual(await words(), ["Speak", "Open thread", "Dismiss*"]);
        assert.equal(await app.run(`${LINE}.placeholder`), "Reply to Search rebuild");
        assert.equal(await app.run(`document.activeElement === ${LINE}`), false, "a phone's keys stay down");
        const at = await app.run(`(() => { const s = ${S}.getBoundingClientRect(), l = ${S}.querySelector('.nc-line').getBoundingClientRect(), b = [...${S}.querySelectorAll('.u-sheet-f > .u-btn')].map((x) => x.getBoundingClientRect()); return { over: b.every((r) => l.bottom <= r.top), inside: l.left >= s.left && l.right <= s.right, h: Math.round(l.height), wide: l.width / s.width > 0.85 }; })()`);
        assert.ok(at.over && at.inside && at.wide && at.h >= (d.touch ? 44 : 32), `a line of its own over the actions: ${J(at)}`);

        await type("Run it again on Friday.");
        assert.deepEqual(await words(), ["Speak", "Send", "Open thread", "Dismiss"], "Send is there, and Dismiss steps back");
        if (d.touch) assert.deepEqual(await app.run(`[...${S}.querySelectorAll('.nc-line button')].map((b) => b.getBoundingClientRect()).filter((r) => r.width < 43.5 || r.height < 43.5).length`), 0, "44px for a finger");
        // Escape leaves the line, its words kept; a file pinned meanwhile never takes the notice from under them.
        await escape();
        await app.until(`!!${S} && document.activeElement !== ${LINE}`, 5_000);
        const file = (await import("./deliverables-seed.mjs")).registerKept(app.hub, { project, thread, name: "Timings.md", mime: "text/markdown", bytes: Buffer.from("# Timings\n\n90 ms.\n") });
        cmd(app.hub, "deliverable.pin", { notice: first, deliverables: [{ deliverable: file }] }, thread);
        await app.until(`/Timings\\.md/.test(${face(first)}?.closest('li').textContent ?? '')`, 15_000);
        await sleep(500);
        assert.equal(await app.run(`${LINE}?.value ?? null`), "Run it again on Friday.", "the sheet stays under words not sent");

        // Sent, it goes on to the file; refused after that, the words are in Notice Focus's own line, with why.
        await app.run(HOLD);
        await app.run("(window.__holdSend = true)");
        await app.run(`(${S}.querySelector('.nc-go').click(), true)`);
        await app.until(`!${S} && !!${view(first)}?.querySelector('.akpin section.dlv')`, 30_000);
        assert.equal(await app.run("window.__refuse()"), true);
        await app.until(`${view(first)}.querySelector('.nc-line textarea')?.value === 'Run it again on Friday.'`, 10_000);
        assert.equal(await app.run(`${view(first)}.querySelector('.nc-error')?.textContent.trim()`), "the thread was archived");

        // Refused with its sheet gone: another notice's line is empty, and this one has its words back as it opens again.
        const [second, third] = [post("Backups finished\n\nNothing else to do."), post("The index is smaller now\n\nBy a third.")];
        await inbox();
        await open(second);
        await type("Which bucket?");
        await app.run(`(${S}.querySelector('.nc-go').click(), true)`);
        await app.until(`${LINE}.value === ''`, 5_000);
        assert.deepEqual(await words(), ["Speak", "Open thread", "Dismiss*"], "sent: the line is empty, and Dismiss leads again");
        await escape();
        await app.run(`(${S}?.querySelector('.u-sheet-x')?.click(), true)`);
        await app.until(`!${S}`, 5_000);
        await app.run("window.__refuse()");
        await sleep(300);
        await open(third);
        assert.equal(await app.run(`${LINE}.value`), "", "never another notice's words");
        await app.run(`(${S}.querySelector('.u-sheet-x').click(), true)`);
        await app.until(`!${S}`, 5_000);
        await sleep(300);
        await open(second);
        await app.until(`${LINE}.value === 'Which bucket?'`, 5_000);
        // Let go: it reaches the thread that posted the notice.
        await app.run("(window.__holdSend = false, true)");
        await app.run(`(${S}.querySelector('.nc-go').click(), true)`);
        await app.run(`(__pill.go(${J({ project, screen: { kind: "thread", id: thread } })}), true)`);
        await app.until(`[...document.querySelectorAll('.th .me')].some((m) => /Which bucket\\?/.test(m.textContent))`, 30_000);
        noErrors(app);
      } finally {
        await app.close();
      }
    });
  }

test("a thread whose many asks are decided at once reads each record once, a few at a time, as each nears the screen, and again for none", { skip, timeout: 240_000 }, async (t) => {
  const app = await appOn(t, "redpill", { width: 1440, height: 900 });
  try {
    const project = madeId(cmd(app.hub, "project.create", { name: "Many asks" }));
    const thread = madeId(cmd(app.hub, "thread.create", { project, title: "Many asks", harness: "claude-code" }));
    const ids = Array.from({ length: 40 }, (_, i) => askOf(cmd(app.hub, "ask.raise", { thread, title: `Pick colour ${i + 1}`, context: "The range needs a colour for each mug before it goes to print.", parts: [{ id: "c", kind: "choice", question: "Which colour?", options: [{ id: "a", label: `Blue ${i + 1}`, consequence: "In stock." }, { id: "b", label: "Green", consequence: "A week's wait." }], recommended: "a" }] }, thread)).id);
    await app.run(`(__pill.go(${J({ project, screen: { kind: "thread", id: thread } })}), true)`);
    // All of them on the page while open: an ask no turn holds keeps its place only in a thread that showed it waiting.
    await app.until(`document.querySelectorAll('.th article.ask').length === ${ids.length}`, 30_000);
    await sleep(1000);
    await app.run(COUNT);
    // Taken off the copy together, the screen at the thread's end: only the receipts about the screen are read.
    cmd(app.hub, "ask.answer_many", { answers: ids.map((ask) => ({ ask, part: "c", value: { kind: "chosen", options: ["a"] } })) });
    await app.until(`document.querySelectorAll('.th article.ask').length === 0 && document.querySelectorAll('.th .arc').length > 4`, 30_000);
    await sleep(1500);
    const tally = () => app.run(`({ ids: ${askReads}, most: window.__most })`);
    const burst = await tally();
    assert.ok(burst.ids.length > 4 && burst.ids.length < ids.length && burst.ids.includes(ids.at(-1)) && !burst.ids.includes(ids[0]), `${burst.ids.length} of ${ids.length} read about the last of them`);
    assert.ok(burst.most <= 4, `${burst.most} out at once`);
    // Read up the thread as a person would, each receipt waited for where it comes on screen.
    const seen = new Set();
    for (let step = 0, top = 1; top > 0; step++) {
      assert.ok(step < 200, `the top not reached: ${seen.size} seen`);
      const at = `(() => {
        const s = document.querySelector('.msgs'), box = s.getBoundingClientRect();
        const on = [...document.querySelectorAll('.th .mc-ask')].filter((e) => { const r = e.getBoundingClientRect(); return r.bottom > box.top && r.top < box.bottom; });
        return { read: on.filter((e) => e.querySelector('.arc')).map((e) => e.dataset.mcKey.slice(4)), waits: on.filter((e) => !e.querySelector('.arc')).length, top: s.scrollTop };
      })()`;
      await app.until(`${at}.waits === 0`, 15_000);
      const now = await app.run(at);
      for (const id of now.read) seen.add(id);
      top = now.top;
      await app.run(`(document.querySelector('.msgs').scrollTop -= 400, true)`);
      await sleep(100);
    }
    assert.deepEqual([...seen].sort(), [...ids].sort(), "a receipt for every one, and no other");
    const all = await tally();
    assert.deepEqual([...all.ids].sort(), [...ids].sort(), "every one read once, and no other");
    assert.ok(all.most <= 4, `${all.most} out at once`);
    // Scrolled through and back, nothing is read again.
    for (const to of [0, 1e6, 0]) {
      await app.run(`(document.querySelector('.msgs').scrollTop = ${to}, true)`);
      await sleep(250);
    }
    assert.equal(await app.run(`${askReads}.length`), ids.length);
    noErrors(app);
  } finally {
    await app.close();
  }
});
