// Asks v2, slice 3b. A follow-up part is shown once the option it hangs on is picked, before that answer is sent,
// and asked once it is; the ask waits only on what is asked. An ask its asker changed while it waited says so
// ("Updated", "Show changes": why, and what changed), and words typed into a part it did not touch stay as typed.
// The conditions read here as the record reads them (`when.ts` against `pill-proto`'s `when.rs`).

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { bareControls } from "./controls.mjs";
import { load } from "./ts.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const madeId = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;
const J = JSON.stringify;

/** An ask's card, in the thread that asked: in Focus, Needs you opens an ask on its own screen instead of a card. */
async function inThread(app, title) {
  const all = rows(app.hub, "ask").filter((x) => x.title === title);
  const a = all.find((x) => x.state === "open") ?? all[0];
  const t = rows(app.hub, "thread").find((x) => x.id === a?.thread);
  await app.run(`__pill.go({ project: ${J(t?.project ?? null)}, screen: { kind: "thread", id: ${J(a?.thread)} } })`);
  await app.until(`(() => { const c = [...document.querySelectorAll('article.ask')].find((x) => x.querySelector('h3 span')?.textContent === ${J(title)}); if (c) c.scrollIntoView({ block: 'center' }); return !!c; })()`, 20_000);
}
const step = (what) => console.log(`step: ${what}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (what, get, ms = 15_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(150);
  }
};

test("conditions, as pure functions: the same answers as the record's", async () => {
  const W = await load("asks/when");
  const chosen = (...options) => ({ kind: "chosen", options });
  const text = (t) => ({ kind: "text", text: t });
  const look = (answers) => (part) => answers[part] ?? null;
  const cases = [
    [{ selected: { part: "p1", option: "b" } }, { p1: chosen("a", "b") }, true],
    [{ selected: { part: "p1", option: "b" } }, { p1: chosen("a") }, false],
    [{ selected: { part: "p1", option: "b" } }, {}, false],
    [{ equals: { part: "p1", value: "yes" } }, { p1: { kind: "yes" } }, true],
    [{ equals: { part: "p1", value: "yes" } }, { p1: { kind: "no" } }, false],
    [{ equals: { part: "p1", value: "always" } }, { p1: { kind: "always", limits: {} } }, true],
    [{ equals: { part: "p1", value: "Paris" } }, { p1: text("  Paris ") }, true],
    [{ equals: { part: "p1", value: "a" } }, { p1: chosen("a") }, true],
    [{ equals: { part: "p1", value: "a" } }, { p1: chosen("a", "b") }, false],
    [{ any_of: { part: "p1", values: ["b", "c"] } }, { p1: chosen("a", "c") }, true],
    [{ any_of: { part: "p1", values: ["b", "c"] } }, { p1: text("b") }, true],
    [{ any_of: { part: "p1", values: ["b", "c"] } }, { p1: chosen("a") }, false],
    // A private value is never read.
    [{ equals: { part: "p1", value: "" } }, { p1: { kind: "given" } }, false],
    [{ any_of: { part: "p1", values: ["", "x"] } }, { p1: { kind: "given" } }, false],
    [{ answered: { part: "p1" } }, { p1: { kind: "given" } }, true],
    [{ non_empty: { part: "p1" } }, { p1: { kind: "given" } }, true],
    [{ non_empty: { part: "p1" } }, { p1: text("  ") }, false],
    [{ non_empty: { part: "p1" } }, { p1: chosen() }, false],
    [{ non_empty: { part: "p1" } }, { p1: { kind: "no" } }, true],
    [{ non_empty: { part: "p1" } }, {}, false],
    [{ all: [{ answered: { part: "p1" } }, { not: { equals: { part: "p2", value: "no" } } }] }, { p1: { kind: "yes" } }, true],
    [{ all: [{ answered: { part: "p1" } }, { not: { equals: { part: "p2", value: "no" } } }] }, { p1: { kind: "yes" }, p2: { kind: "no" } }, false],
    [{ any: [{ selected: { part: "p1", option: "a" } }, { answered: { part: "p2" } }] }, { p2: text("x") }, true],
    [{ any: [{ selected: { part: "p1", option: "a" } }, { answered: { part: "p2" } }] }, {}, false],
    [{ unknown: { part: "p1" } }, { p1: { kind: "yes" } }, false],
  ];
  for (const [when, answers, want] of cases) assert.equal(W.evalWhen(when, look(answers)), want, `${J(when)} with ${J(answers)}`);

  const answered = (value) => ({ value });
  const parts = (p1, p2, p3) => [
    { id: "p1", answer: p1 },
    { id: "p2", when: { selected: { part: "p1", option: "other" } }, answer: p2 },
    { id: "p3", when: { answered: { part: "p2" } }, answer: p3 },
  ];
  assert.deepEqual([...W.activePartIds(parts(answered(chosen("other")), answered(text("The roof"))))].sort(), ["p1", "p2", "p3"]);
  assert.deepEqual([...W.activePartIds(parts(answered(chosen("hall")), answered(text("The roof")), answered({ kind: "yes" })))].sort(), ["p1"], "a part not asked reads as unanswered down the line");
  assert.deepEqual([...W.activePartIds(parts(null, null))].sort(), ["p1"]);
  assert.deepEqual([...W.activePartIds(parts(null, null), (id) => (id === "p1" ? chosen("other") : null))].sort(), ["p1", "p2"], "an option picked, not yet sent, opens its follow-up");
  const cycle = [{ id: "a", when: { answered: { part: "b" } } }, { id: "b", when: { answered: { part: "a" } } }, { id: "c" }];
  assert.deepEqual([...W.activePartIds(cycle)], ["c"]);
  assert.deepEqual(W.whenParts({ all: [{ answered: { part: "p1" } }, { not: { selected: { part: "p2", option: "x" } } }, { answered: { part: "p1" } }] }), ["p1", "p2"]);
});

test("Needs you's quick paths answer only parts asked now, and never one whose answer opens or closes a follow-up", async () => {
  const Q = await load("asks/quick");
  const choice = (id, rec, extra = {}) => ({ id, spec: { kind: "choice", question: "Which?", options: [{ id: "a", label: "A", consequence: "x" }, { id: "b", label: "B", consequence: "y" }] }, recommended: rec, ...extra });
  const followUp = (on, option) => ({ id: "p2", spec: { kind: "text", question: "Then what?" }, when: { selected: { part: on, option } } });
  const approve = (id, extra = {}) => ({ id, spec: { kind: "approve", action: "Book it", does: "Books it.", where: "The site", undo: "Cancel it." }, ...extra });
  const ids = (list) => (list ?? []).map((x) => x.part?.id ?? x.part ?? x.id);

  // Taking the recommendation would open a follow-up: nothing taken in one tap; the card opens.
  const opens = { id: "ask_a", parts: [choice("p1", "b"), followUp("p1", "b")] };
  assert.deepEqual(ids(Q.openAsked(opens)), ["p1"], "the follow-up is not asked yet");
  assert.equal(Q.quickPlan(opens), null);
  assert.equal(Q.recommended(opens), null);
  assert.equal(Q.batchAnswers(opens, undefined), null);
  const yesOpens = { id: "ask_c", parts: [approve("p1"), { id: "p2", spec: { kind: "text", question: "Why?" }, when: { equals: { part: "p1", value: "yes" } } }] };
  assert.equal(Q.approvablePart(yesOpens), null, "a yes that opens a follow-up is approved on the card");

  // It does not: only the parts asked now are answered, the follow-up not taken left out.
  const stays = { id: "ask_d", parts: [choice("p1", "a"), followUp("p1", "b"), approve("p3", { recommended: "yes" })] };
  const plan = Q.quickPlan(stays);
  assert.deepEqual(plan.steps.map((step) => [step.part.id, step.value?.kind ?? step.how]), [["p1", "chosen"], ["p3", "yes"]]);
  assert.equal(Q.recommended(stays).part, "p1");
  assert.deepEqual(Q.batchAnswers(stays, undefined), [{ part: "p1", value: { kind: "chosen", options: ["a"] } }, { part: "p3", value: { kind: "yes" } }]);
  assert.equal(Q.approvablePart(stays).id, "p3");
  // A pick in Quick view that opens the follow-up: never sent unseen.
  assert.equal(Q.batchAnswers(stays, { p1: { part: "p1", id: "b", value: { kind: "chosen", options: ["b"] }, label: "B" } }), null);
  // Answered parts and parts not asked are never planned.
  const answered = { id: "ask_e", parts: [choice("p1", "a", { answer: { value: { kind: "chosen", options: ["b"] } } }), followUp("p1", "b"), approve("p3")] };
  assert.equal(Q.quickPlan(answered), null, "the follow-up the answer opened needs words");
  assert.equal(Q.approvablePart(answered).id, "p3");
});

const card = (title) => `[...document.querySelectorAll('article.ask')].find((a) => a.querySelector('h3 span')?.textContent === ${J(title)})`;
const partWith = (c, words) => `[...${c}.querySelectorAll('.pt')].find((p) => p.textContent.includes(${J(words)}))`;
const typeInto = (el, text) => `(() => { const f = ${el}; const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(f), 'value').set; set.call(f, ${J(text)}); f.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`;
const orangeish = `((c) => { const m = c.match(/\\d+(\\.\\d+)?/g)?.map(Number) ?? []; const [r, g, b] = m; return r > 180 && b < 120 && r - b > 90 && g > 60 && g < 200; })`;

/** The app on a hub offering `features`, whatever the environment the suite runs in asks for. */
async function openOn(features, opts) {
  const had = process.env.PILL_DEMO_HUB_ENV;
  process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: features });
  try {
    return await openApp(opts);
  } finally {
    if (had === undefined) delete process.env.PILL_DEMO_HUB_ENV;
    else process.env.PILL_DEMO_HUB_ENV = had;
  }
}

// Answered on the thread's own card, question by question, as a hub without `asks_notices_ux_v2` has it.
for (const [width, height] of [
  [1440, 900],
  [390, 844],
]) {
  test(`branches and updates at ${width}: a follow-up shown as its option is picked, and an update that keeps what was typed`, async (t) => {
    const app = await openOn("-asks_notices_ux_v2", { width, height, signal: t.signal });
    await app.listen();
    try {
      const project = app.world.projects[0];
      const routines = rows(app.hub, "routine");
      const routine = routines.find((r) => r.scope?.project === project) ?? routines[0];
      const ran = madeId(cmd(app.hub, "thread.create", { project, title: `Routine run, branches ${width}`, origin: { kind: "routine", routine: routine.id } }));
      assert.ok(ran, "the run");
      const TITLE = `Book the launch venue ${width}`;
      const raised = cmd(app.hub, "ask.raise", {
        thread: ran,
        title: TITLE,
        context: "The spring launch needs a venue booked by Friday, and the team is waiting on it.",
        parts: [
          { id: "venue", kind: "choice", question: "Which venue?", options: [{ id: "hall", label: "The old hall", consequence: "Seats 200, booked today." }, { id: "other", label: "Somewhere else", consequence: "You name it." }] },
          { id: "where", kind: "text", question: "Where, then?", when: { selected: { part: "venue", option: "other" } } },
          { id: "notes", kind: "text", required: false, question: "Anything the venue should know?" },
        ],
      });
      const ask = rows(app.hub, "ask").find((a) => a.title === TITLE && a.state === "open");
      assert.ok(ask, J(raised).slice(0, 800));

      step(`${width} only what is asked shows`);
      await inThread(app, TITLE);
      const c = card(TITLE);
      await app.until(`!!${c}?.querySelector('.aop-o input[value="other"]')`, 20_000);
      assert.equal(await app.run(`!!${partWith(c, "Where, then?")}`), false, "the follow-up waits for its option");

      step(`${width} picking the option shows the follow-up at once, read-only until the choice is sent`);
      await app.run(`${c}.querySelector('.aop-o input[value="other"]').click()`);
      await app.until(`!!${partWith(c, "Where, then?")}`);
      assert.equal(await app.run(`${partWith(c, "Where, then?")}.classList.contains('apend')`), true);
      assert.equal(await app.run(`!!${partWith(c, "Where, then?")}.querySelector('textarea, input')`), false, "nothing to answer before the choice is in");
      await app.run(`${c}.querySelector('.aop-o input[value="hall"]').click()`);
      await app.until(`!${partWith(c, "Where, then?")}`);
      await app.run(`${c}.querySelector('.aop-o input[value="other"]').click()`);
      await app.until(`!!${partWith(c, "Where, then?")}`);
      await app.run(`[...${c}.querySelectorAll('.acts .btn')].find((b) => b.textContent.trim() === 'Choose').click()`);
      await waitFor("venue chosen", () => rows(app.hub, "ask").find((a) => a.id === ask.id)?.parts?.find((p) => p.id === "venue")?.answer);
      await app.until(`!!${partWith(c, "Where, then?")}?.querySelector('textarea, input') && !${partWith(c, "Where, then?")}.classList.contains('apend')`, 15_000);

      step(`${width} words typed, not sent; then the asker updates the ask`);
      const field = `${partWith(c, "Where, then?")}.querySelector('textarea, input')`;
      await app.run(typeInto(field, "The roof terrace, if it is free"));
      await sleep(200);
      const updated = cmd(app.hub, "ask.update", {
        ask: ask.id,
        reason: "The caterer needs a head count, so the ask now asks for one.",
        title: TITLE,
        add_parts: [{ kind: "text", question: "Roughly how many people?" }],
      });
      assert.ok(updated.ok !== false, J(updated).slice(0, 400));
      await app.until(`!!${c}?.querySelector('.aupd-b') && !!${partWith(c, "Roughly how many people?")}`, 15_000);
      assert.equal(await app.run(`${c}.querySelector('.aupd-b').textContent.trim()`), "Updated");
      assert.equal(await app.run(`${field}.value`), "The roof terrace, if it is free", "what was typed stays");
      assert.equal(await app.run(`${orangeish}(getComputedStyle(${c}.querySelector('.aupd-b')).backgroundColor) || ${orangeish}(getComputedStyle(${c}.querySelector('.aupd-b')).color)`), false);

      step(`${width} Show changes: why, and what changed`);
      await app.run(`${c}.querySelector('.aupd > summary').click()`);
      await app.until(`${c}.querySelector('.aupd').open`);
      const shown = await app.run(`${c}.querySelector('.aupd ol').innerText`);
      assert.ok(shown.includes("The caterer needs a head count") && shown.includes("Added part p4"), shown);
      assert.ok(!/\b[a-z]{2,8}_[0-9A-HJKMNP-TV-Z]{26}\b/.test(shown), `no raw ids: ${shown}`);
      const overflow = await app.run(`(() => { const out = []; const r = ${c}.getBoundingClientRect(); for (const e of ${c}.querySelectorAll('.aupd, .aupd *, .aupd-b')) { const b = e.getBoundingClientRect(); if (b.width && (b.right > r.right + 0.5 || b.left < r.left - 0.5)) out.push(e.tagName + '.' + e.className); } return out; })()`);
      assert.deepEqual(overflow, [], "nothing runs past the card");
      assert.deepEqual(await app.run(bareControls), [], "a bare control");

      step(`${width} a part rewritten under a pick: the stale pick is dropped and said; an untouched part keeps its words`);
      const LUNCH = `Order the launch lunch ${width}`;
      cmd(app.hub, "ask.raise", {
        thread: ran,
        title: LUNCH,
        context: "The launch lunch needs ordering today so the caterer can deliver on Friday.",
        parts: [
          { id: "food", kind: "choice", question: "What food?", options: [{ id: "sandwiches", label: "Sandwiches", consequence: "Cold, easy to share." }, { id: "pizza", label: "Pizza", consequence: "Hot, needs plates." }] },
          { id: "diet", kind: "text", required: false, question: "Any dietary needs?" },
        ],
      });
      const lunch = rows(app.hub, "ask").find((x) => x.title === LUNCH && x.state === "open");
      assert.ok(lunch, "the lunch ask");
      await inThread(app, LUNCH);
      const k = card(LUNCH);
      await app.until(`!!${k}?.querySelector('.aop-o input[value="pizza"]') && !!${partWith(k, "Any dietary needs?")}?.querySelector('textarea, input')`, 20_000);
      await app.run(`${k}.querySelector('.aop-o input[value="pizza"]').click()`);
      const diet = `${partWith(k, "Any dietary needs?")}.querySelector('textarea, input')`;
      await app.run(typeInto(diet, "Two vegetarians"));
      await sleep(200);
      const rewrote = cmd(app.hub, "ask.update", {
        ask: lunch.id,
        reason: "The pizza place is closed on Fridays.",
        replace_parts: [{ id: "food", kind: "choice", question: "What food?", options: [{ id: "sandwiches", label: "Sandwiches", consequence: "Cold, easy to share." }, { id: "salad", label: "Salad bowls", consequence: "Light, one each." }] }],
      });
      assert.ok(rewrote.ok !== false, J(rewrote).slice(0, 400));
      await app.until(`!!${k}.querySelector('.aop-o input[value="salad"]') && !!${partWith(k, "What food?")}?.querySelector('.apchg')`, 15_000);
      assert.equal(await app.run(`${partWith(k, "What food?")}.querySelector('.apchg').textContent.trim()`), "This part was updated. Check your answer.");
      assert.equal(await app.run(`[...${k}.querySelectorAll('.aop-o input')].some((i) => i.checked)`), false, "the pick of an option it no longer offers is dropped");
      assert.equal(await app.run(`${diet}.value`), "Two vegetarians", "an untouched part keeps its words");
      assert.equal(await app.run(`!!${partWith(k, "Any dietary needs?")}.querySelector('.apchg')`), false, "and says nothing");
      // Picked again, the notice has done its work.
      await app.run(`${k}.querySelector('.aop-o input[value="salad"]').click()`);
      await app.until(`!${partWith(k, "What food?")}.querySelector('.apchg')`);

      step(`${width} an approval rewritten on screen: the first tap is refused as rewritten, and is the look; the next is taken`);
      const BOOK = `Book the caterer ${width}`;
      cmd(app.hub, "ask.raise", {
        thread: ran,
        title: BOOK,
        context: "The caterer needs a booking today so the launch lunch arrives on Friday.",
        parts: [
          { id: "book", kind: "approve", action: "Book the caterer", does: "Books lunch for 40.", where: "The caterer's site", undo: "Cancel by Wednesday." },
        ],
      });
      const booking = rows(app.hub, "ask").find((x) => x.title === BOOK && x.state === "open");
      assert.ok(booking, "the booking ask");
      await inThread(app, BOOK);
      const b = card(BOOK);
      const approveBtn = `[...${partWith(b, "Books lunch")}?.querySelectorAll('.acts button') ?? []].find((x) => x.textContent.trim() === 'Approve')`;
      await app.until(`!!${approveBtn}`, 20_000);
      const rewrote2 = cmd(app.hub, "ask.update", {
        ask: booking.id,
        reason: "The caterer raised the count to 60.",
        replace_parts: [{ id: "book", kind: "approve", action: "Book the caterer", does: "Books lunch for 60.", where: "The caterer's site", undo: "Cancel by Wednesday." }],
      });
      assert.ok(rewrote2.ok !== false, J(rewrote2).slice(0, 400));
      const fresh = `[...${partWith(b, "Books lunch for 60")}?.querySelectorAll('.acts button') ?? []].find((x) => x.textContent.trim() === 'Approve')`;
      await app.until(`!!${partWith(b, "Books lunch for 60")}?.querySelector('.apchg') && !!${fresh}`, 15_000);
      await app.run(`${fresh}.click()`);
      await app.until(`(${partWith(b, "Books lunch for 60")}?.textContent ?? '').includes('This part was just rewritten. Check it, then answer again.')`, 15_000);
      assert.equal(await app.run(`!!${partWith(b, "Books lunch for 60")}.querySelector('.apchg')`), false, "the refusal is the look");
      assert.ok(!rows(app.hub, "ask").find((x) => x.id === booking.id).parts.find((p) => p.id === "book").answer, "nothing taken on words not read");
      await app.run(`${fresh}.click()`);
      const taken = await waitFor("approved", () => rows(app.hub, "ask").find((x) => x.id === booking.id)?.parts?.find((p) => p.id === "book")?.answer);
      assert.deepEqual(taken.value, { kind: "yes" });

      const errors = app.said.filter((s) => (s.level === "error" && !s.text.startsWith("[network]")) || /PRIMITIVE_IN_EFFECT_CALLBACK|CLEANUP_IN_FORBIDDEN_SCOPE/.test(s.text));
      assert.deepEqual(errors, [], "no errors on the console");
    } finally {
      await app.close();
    }
  });
}

// Where the hub offers the second layout (`asks_notices_ux_v2`), a thread's card of several plain questions is where each
// stands and one Send; they are answered on the ask's page, one press away. What the cases above promise holds there too: a
// follow-up shown only once its option is picked, an update that keeps what was typed and drops a pick no longer offered,
// and nothing sent while a question still needs the member. An approval keeps its own buttons on either.
for (const [width, height] of [
  [1440, 900],
  [390, 844],
]) {
  test(`branches and updates at ${width}, on the short card: it follows what is picked and typed on the ask's page, and an update made meanwhile`, async (t) => {
    const app = await openOn("redpill", { width, height, signal: t.signal });
    await app.listen();
    try {
      const project = app.world.projects[0];
      const routines = rows(app.hub, "routine");
      const routine = routines.find((r) => r.scope?.project === project) ?? routines[0];
      const thread = madeId(cmd(app.hub, "thread.create", { project, title: `Routine run, short card ${width}`, origin: { kind: "routine", routine: routine.id } }));
      const raise = (title, parts) => {
        cmd(app.hub, "ask.raise", { thread, title, context: "The spring launch needs this settled by Friday, and the team is waiting on it.", parts });
        const row = rows(app.hub, "ask").find((a) => a.title === title && a.state === "open");
        assert.ok(row, title);
        return row.id;
      };
      const TITLE = `Book the launch venue, short ${width}`;
      const ask = raise(TITLE, [
        { id: "venue", kind: "choice", question: "Which venue?", options: [{ id: "hall", label: "The old hall", consequence: "Seats 200, booked today." }, { id: "other", label: "Somewhere else", consequence: "You name it." }] },
        { id: "where", kind: "text", question: "Where, then?", when: { selected: { part: "venue", option: "other" } } },
        { id: "notes", kind: "text", required: false, question: "Anything the venue should know?" },
      ]);
      const c = card(TITLE);
      const page = `document.querySelector(${J(`.main.akv[data-ask="${ask}"]`)})`;
      const lines = () => app.run(`[...${c}.querySelectorAll('.agl-r')].map((r) => [r.querySelector('.agl-q').textContent, r.querySelector('.agl-a').textContent])`);
      const acts = () => app.run(`[...${c}.querySelectorAll('.agl-pt > .acts > .btn')].map((b) => (b.classList.contains('pri') ? '*' : '') + b.textContent.trim())`);
      const back = async () => {
        await app.run(`(__pill.go(${J({ project, screen: { kind: "thread", id: thread } })}), true)`);
        await app.until(`!!${c}?.querySelector('.agl')`, 20_000);
      };
      const answered = (id) => (rows(app.hub, "ask").find((a) => a.id === id)?.parts ?? []).filter((p) => p.answer).map((p) => p.id);

      step(`${width} short: only what is asked shows, and nothing is sent for the member`);
      await back();
      assert.deepEqual(await lines(), [["Which venue?", "No answer yet"], ["Anything the venue should know?", "Optional"]], "the follow-up waits for its option");
      assert.deepEqual(await acts(), ["*Review"], "no Send while a question needs the member");
      assert.equal(await app.run(`${c}.querySelectorAll('.aop-o, textarea').length`), 0, "answered on the ask's page, never half here");

      step(`${width} short: Review opens the ask expanded; the option picked there shows its follow-up`);
      await app.run(`([...${c}.querySelectorAll('.agl-pt .btn')].find((b) => b.textContent.trim() === 'Review').click(), true)`);
      await app.until(`!!${page}?.querySelector('[data-part="venue"] .aop-o input[value="other"]')`, 20_000);
      assert.equal(await app.run(`${page}.hasAttribute('data-single-expand')`), true);
      assert.equal(await app.run(`!!${page}.querySelector('[data-part="where"]')`), false);
      await app.run(`(${page}.querySelector('[data-part="venue"] .aop-o input[value="other"]').click(), true)`);
      await app.until(`!!${page}.querySelector('[data-part="where"] textarea, [data-part="where"] input')`, 10_000);
      await app.run(typeInto(`${page}.querySelector('[data-part="where"] textarea, [data-part="where"] input')`, "The roof terrace, if it is free"));
      await sleep(200);
      await back();
      assert.deepEqual(await lines(), [["Which venue?", "Somewhere else"], ["Where, then?", "The roof terrace, if it is free"], ["Anything the venue should know?", "Optional"]], "the card says what Send would give");
      assert.deepEqual(answered(ask), [], "nothing sent by picking");

      step(`${width} short: an update adds a question: said on the card, what was typed kept, and no Send`);
      const updated = cmd(app.hub, "ask.update", { ask, reason: "The caterer needs a head count, so the ask now asks for one.", title: TITLE, add_parts: [{ kind: "text", question: "Roughly how many people?" }] });
      assert.ok(updated.ok !== false, J(updated).slice(0, 400));
      await app.until(`!!${c}?.querySelector('.aupd-b') && ${c}.querySelectorAll('.agl-r').length === 4`, 15_000);
      assert.deepEqual((await lines()).slice(1), [["Where, then?", "The roof terrace, if it is free"], ["Anything the venue should know?", "Optional"], ["Roughly how many people?", "No answer yet"]]);
      assert.deepEqual(await acts(), ["*Review"]);
      await app.run(`(${c}.querySelector('.aupd > summary').click(), true)`);
      assert.match(await app.run(`${c}.querySelector('.aupd ol').innerText`), /The caterer needs a head count/);

      step(`${width} short: a pick of an option no longer offered is dropped, never sent, nor another put in its place: it is picked again on the ask`);
      const LUNCH = `Order the launch lunch, short ${width}`;
      const lunch = raise(LUNCH, [
        { id: "food", kind: "choice", question: "What food?", options: [{ id: "sandwiches", label: "Sandwiches", consequence: "Cold, easy to share." }, { id: "pizza", label: "Pizza", consequence: "Hot, needs plates." }], recommended: "sandwiches" },
        { id: "when", kind: "choice", question: "When?", options: [{ id: "noon", label: "Noon", consequence: "Before the talk." }, { id: "one", label: "One", consequence: "After it." }], recommended: "noon" },
      ]);
      const k = card(LUNCH);
      const lunchPage = `document.querySelector(${J(`.main.akv[data-ask="${lunch}"]`)})`;
      const said = () => app.run(`[...${k}.querySelectorAll('.agl-r')].map((r) => [r.querySelector('.agl-a').textContent, r.dataset.state])`);
      const send = `[...${k}.querySelectorAll('.agl-pt .btn')].find((b) => /^Send/.test(b.textContent.trim()))`;
      await app.until(`!!${k}?.querySelector('.agl')`, 20_000);
      assert.deepEqual(await said(), [["Sandwiches", "recommended"], ["Noon", "recommended"]]);
      assert.equal(await app.run(`${send}.textContent.trim()`), "Send 2 recommended");
      await app.run(`([...${k}.querySelectorAll('.agl-pt .btn')].find((b) => b.textContent.trim() === 'Review').click(), true)`);
      await app.until(`!!${lunchPage}?.querySelector('.aop-o input[value="pizza"]')`, 20_000);
      await app.run(`(${lunchPage}.querySelector('.aop-o input[value="pizza"]').click(), true)`);
      await sleep(200);
      await app.run(`(__pill.go(${J({ project, screen: { kind: "thread", id: thread } })}), true)`);
      await app.until(`${k}?.querySelector('.agl-a')?.textContent === 'Pizza'`, 20_000);
      assert.equal(await app.run(`${send}.textContent.trim()`), "Send 2 answers", "one of them the member's own");
      const rewrote = cmd(app.hub, "ask.update", { ask: lunch, reason: "The pizza place is closed on Fridays.", replace_parts: [{ id: "food", kind: "choice", question: "What food?", options: [{ id: "sandwiches", label: "Sandwiches", consequence: "Cold, easy to share." }, { id: "salad", label: "Salad bowls", consequence: "Light, one each." }], recommended: "salad" }] });
      assert.ok(rewrote.ok !== false, J(rewrote).slice(0, 400));
      await app.until(`${k}?.querySelector('.agl-a')?.textContent === 'No answer yet'`, 15_000);
      assert.deepEqual(await said(), [["No answer yet", "open"], ["Noon", "recommended"]]);
      assert.equal(await app.run(`!!${send}`), false, "nothing to send until it is");
      await app.run(`([...${k}.querySelectorAll('.agl-pt .btn')].find((b) => b.textContent.trim() === 'Review').click(), true)`);
      await app.until(`!!${lunchPage}?.querySelector('.aop-o input[value="salad"]')`, 20_000);
      await app.run(`(${lunchPage}.querySelector('.aop-o input[value="salad"]').click(), true)`);
      await sleep(200);
      await app.run(`(__pill.go(${J({ project, screen: { kind: "thread", id: thread } })}), true)`);
      await app.until(`${k}?.querySelector('.agl-a')?.textContent === 'Salad bowls' && !!${send}`, 20_000);
      await app.run(`(${send}.click(), true)`);
      const row = await waitFor("lunch answered", () => ((a) => (a?.state === "answered" ? a : null))(rows(app.hub, "ask").find((a) => a.id === lunch)));
      assert.deepEqual(row.parts.map((p) => p.answer.value.options), [["salad"], ["noon"]], "what the card said is what was sent");

      step(`${width} short: one question that would do something, and each part keeps its own buttons`);
      const BOTH = `Book the caterer, short ${width}`;
      raise(BOTH, [
        { id: "book", kind: "approve", action: "Book the caterer", does: "Books lunch for 40.", where: "The caterer's site", undo: "Cancel by Wednesday." },
        { id: "extra", kind: "text", required: false, question: "Anything the caterer should know?" },
      ]);
      const b = card(BOTH);
      await app.until(`!!${partWith(b, "Book the caterer?")} && !!${partWith(b, "Anything the caterer should know?")}`, 20_000);
      assert.deepEqual(await app.run(`[${b}.querySelectorAll('.agl').length, [...${b}.querySelectorAll('.acts button')].some((x) => x.textContent.trim() === 'Approve')]`), [0, true]);

      const errors = app.said.filter((s) => (s.level === "error" && !s.text.startsWith("[network]")) || /PRIMITIVE_IN_EFFECT_CALLBACK|CLEANUP_IN_FORBIDDEN_SCOPE/.test(s.text));
      assert.deepEqual(errors, [], "no errors on the console");
    } finally {
      await app.close();
    }
  });
}
