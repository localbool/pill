// N3b/N3c: a share's approval ask, with the link's password set in the same press, in Inbox, in a thread and in the
// In-app chat. Pure modules are run (which part is one, its terms, where it stands in the chat); the wiring is read as
// source; then the live app on the demo hub: a password too short holds Allow alone, a password the hub refuses answers
// nothing and is kept nowhere, and a plain Allow once from the chat answers the ask.
// The hub's side (the hash, the card, who is told) is `crates/hub/tests/cards_tools.rs`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";
import { openApp } from "./browser.mjs";
import { approvalAsk, approvalPart, approvalTerms } from "./card-approval-ask.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const source = (p) => readFileSync(resolve(here, "../src", p), "utf8");
const J = JSON.stringify;

test("only the gate's own part is a share's approval: its id, its options and no other", async () => {
  const { isCardApprovalPart } = await load("asks/cardApproval");
  assert.equal(isCardApprovalPart(approvalPart()), true);
  assert.equal(isCardApprovalPart(approvalPart({ always: false })), true, "Home work is never offered Always");
  const p = approvalPart();
  assert.equal(isCardApprovalPart({ ...p, id: "p1" }), false);
  assert.equal(isCardApprovalPart({ ...p, spec: { ...p.spec, options: [...p.spec.options, { id: "other", label: "Other" }] } }), false);
  assert.equal(isCardApprovalPart({ ...p, spec: { ...p.spec, options: p.spec.options.slice(0, 1) } }), false);
  assert.equal(isCardApprovalPart({ ...p, spec: { ...p.spec, kind: "pick" } }), false);
  for (const none of [null, undefined, {}, { id: "share" }]) assert.equal(isCardApprovalPart(none), false);
});

test("its terms are the hub's, as rows; typing a password hides the link's preview", async () => {
  const { readTerms, termRows, offersAlways, shareDone, noTerms, maybeYet, TERMS_AGAIN, waitingRows, guarded } = await load("asks/cardApproval");
  const values = (t, typed = "", titled = false) => termRows(readTerms(t), typed, titled).map((r) => `${r.label}: ${r.value}`);
  assert.deepEqual(values(approvalTerms()), ["Card: December payroll", "Type: Stat", "Expires: In 7 days", "Password: None", "Link preview: Shown"]);
  assert.deepEqual(values(approvalTerms({ days: 1 }), "open sesame", true), ["Type: Stat", "Expires: In 1 day", "Password: Set by you", "Link preview: Hidden"]);
  assert.deepEqual(values(approvalTerms(), "   ").slice(3), ["Password: None", "Link preview: Shown"], "spaces are no password");
  const word = (o, typed) => values(approvalTerms(o), typed)[3];
  assert.deepEqual([word({ by: "agent" }), word({ by: "member" }), word({ by: "agent", replaces: true }), word({ replaces: true }), word({ by: "agent", replaces: true }, "open sesame")], ["Password: Set by the agent", "Password: Set by you", "Password: Set by the agent, in place of yours", "Password: None, yours is taken off", "Password: Set by you"]);
  assert.equal(values(approvalTerms({ days: null, kind: "interactive_html" })).slice(1, 3).join(), "Type: Mini-app,Expires: Never");
  assert.equal(readTerms(null), null, "an ask kept before its terms were");
  assert.deepEqual([guarded(null, " "), guarded(null, "x"), guarded(readTerms(approvalTerms({ by: "agent" })), "")], [false, true, true]);
  assert.deepEqual([offersAlways(approvalPart()), offersAlways(approvalPart({ always: false }))], [true, false]);
  assert.deepEqual([shareDone("allow_once", false), shareDone("always", true), shareDone("in_app_only", false), shareDone("decline", false)], ["Allowed once", "Always allowed \u00b7 this card has your password", "Kept in-app only", "Declined"]);
  // No terms to have, or none now: only the first draws plain buttons.
  for (const why of ["ask_1 is not an approval this hub asked for a card", "`cards.approval` is not one of the reads", "this ask is for another member"]) assert.equal(noTerms(why), true, why);
  for (const why of ["database is locked", "", "not in time"]) assert.equal(noTerms(why), false, why);
  // Raised a moment before its terms are kept: asked again twice. Nothing else a hub says is.
  assert.deepEqual([...TERMS_AGAIN], [250, 750]);
  assert.equal(maybeYet("ask_1 is not an approval this hub asked for a card"), true);
  for (const why of ["`cards.approval` is not one of the reads", "this ask is for another member", "database is locked"]) assert.equal(maybeYet(why), false, why);
  // While they are read, the same rows stand with their values blank.
  for (const titled of [false, true]) assert.deepEqual(waitingRows(titled).map((r) => r.label), termRows(readTerms(approvalTerms()), "", titled).map((r) => r.label));
});

test("a change to a link that is out already says so, and what each answer does that its button does not", async () => {
  const { readTerms, termRows, shareHeading, answerNotes, shareDone } = await load("asks/cardApproval");
  const [live, fresh] = [readTerms(approvalTerms({ live: true })), readTerms(approvalTerms())];
  assert.deepEqual([live.alreadyPublic, fresh.alreadyPublic, readTerms({ title: "Kept before it was said" }).alreadyPublic], [true, false, false]);
  assert.deepEqual(termRows(live, "")[0], { label: "Status", value: "Already public" });
  assert.deepEqual(termRows(live, "", true)[0], { label: "Status", value: "Already public" }, "in the chat's bubble too");
  assert.ok(!termRows(fresh, "").some((r) => r.label === "Status"));
  assert.deepEqual([shareHeading(live), shareHeading(fresh)], [approvalAsk({ live: true }).title, approvalAsk().title], "as the hub titles each");
  const notes = (...a) => answerNotes(...a).map((n) => `${n.label}: ${n.value}`);
  assert.deepEqual(notes(fresh, true, true), ["Always in project: Approves future public cards"]);
  assert.deepEqual(notes(null, true, false), ["Always in Assistant: Approves future public cards"], "while the terms are read too");
  assert.deepEqual(notes(fresh, false, false), [], "never offered Always: nothing to say");
  assert.deepEqual(notes(live, false, false), ["Keep in-app: Agent takes the link down", "Decline: Link stays public"]);
  // The hub takes the link down as the agent takes the answer up: nothing here says it is down already.
  assert.doesNotMatch(`${notes(live, false, false)[0]} ${shareDone("in_app_only", false, true)}`, /\b(is|now) (off|down)\b|taken down|turned off/i);
  assert.deepEqual([shareDone("decline", false, true), shareDone("in_app_only", false, true), shareDone("allow_once", false, true)], ["Declined \u00b7 link still public", "Kept in-app \u00b7 link coming down", "Allowed once"]);
});

test("a share is never answered from a row, a sweep or a key: only on its ask", async () => {
  const Q = await load("asks/quick");
  const { rowAnswer, SHARE_ROW } = await load("asks/rowAnswer");
  const { gistOf } = await load("asks/gist");
  const ask = { id: "ask_1", state: "open", parts: [approvalPart()] };
  assert.equal(Q.quickPlan(ask), null);
  assert.equal(Q.recommended(ask), null);
  assert.equal(Q.recommendationOf(approvalPart()), null);
  assert.equal(Q.outsideOrDeleting(ask), true);
  assert.deepEqual(rowAnswer(ask, () => ({}), () => 0, () => 0), { ok: false, why: SHARE_ROW });
  assert.equal(gistOf({ ...ask, title: approvalAsk().title, brief: { context: approvalAsk().context } }), "", "its title and its tag say it all");
  // Any other choice is as it was.
  const other = { ...ask, parts: [{ ...approvalPart(), id: "p1" }] };
  assert.equal(Q.recommended(other).label, "Allow once");
  assert.equal(rowAnswer(other, () => ({}), () => 0, () => 0).ok, true);
  assert.equal(gistOf(other), "This card gets a public pill.link anyone with the link can open.");
});

test("the chat takes its own thread's open shares, each where it was asked for, never inside a run", async () => {
  const { chatApprovals, withShares } = await load("chat/approvals");
  const { isCardApprovalPart: draws } = await load("asks/cardApproval");
  const ask = (id, thread, at, part = approvalPart()) => ({ id, thread, raised: { at }, parts: [part] });
  const asks = [ask("ask_b", "thr_1", 30), ask("ask_a", "thr_1", 10), ask("ask_c", "thr_2", 5), ask("ask_d", "thr_1", 7, { ...approvalPart(), answer: {} }), ask("ask_e", "thr_1", 6, { id: "p1", spec: { kind: "approve" } })];
  assert.deepEqual(chatApprovals(asks, "thr_1", draws).map((a) => a.id), ["ask_a", "ask_b"]);
  assert.deepEqual(chatApprovals(asks, null, draws), []);
  assert.deepEqual(chatApprovals(asks, "thr_1", () => false), [], "cards off on the hub: none in the chat");
  const run = (key, at) => ({ kind: "run", key, side: "in", cue: null, bubbles: [{ message: { at } }] });
  const lines = [{ kind: "stamp", key: "s1", text: "" }, run("r1", 10), { kind: "stamp", key: "s2", text: "" }, run("r2", 50), { kind: "typing", key: "typing" }];
  const keys = (shares) => withShares(lines, shares).map((l) => l.key);
  assert.deepEqual(keys([]), ["s1", "r1", "s2", "r2", "typing"]);
  assert.deepEqual(keys([{ id: "b", at: 60, word: "" }, { id: "a", at: 20, word: "" }]), ["s1", "r1", "share-a", "s2", "r2", "share-b", "typing"], "never between a stamp and what it dates; typing stays last");
  assert.deepEqual(keys([{ id: "a", at: 20, word: "" }, { id: "b", at: 21, word: "Declined" }]).slice(1, 4), ["r1", "share-a", "share-b"]);
  assert.deepEqual(withShares([], [{ id: "a", at: 1, word: "" }]).map((l) => l.key), ["share-a"]);
});

test("a typed password is held in the part alone, and goes by cards.approve, never an ask.answer", () => {
  const part = source("asks/CardApprovalPart.tsx");
  assert.doesNotMatch(part, /\bhold\(|localStorage|sessionStorage|deviceDrafts/);
  assert.match(part, /if \(yes && given\) \{\s*try \{\s*await approveShare\(/);
  assert.match(part, /answerOnce\(askId\(\), pid\(\), \{ kind: "chosen", options: \[choice\] \}\)/);
  assert.match(source("chat/cardsData.ts"), /await read\("cards\.approve", args\)/);
  // Another ask drawn in its place starts empty, a rewrite is marked as answerOnce marks one, and typing is not read out.
  assert.match(part, /if \(ask !== read\) \{[^}]*setPassword\(""\);\s*setShown\(false\);/);
  // Asked again for terms not kept yet, never after it is gone or shows another ask.
  assert.match(part, /return \(\) => \{\s*left = true;\s*clearTimeout\(again\);/);
  assert.match(part, /isRewrittenRefusal\(reason\)\) refusedAsRewritten\(/);
  assert.match(part, /aria-live="off"/);
  // The page's own bar never draws a second set of answers for it.
  assert.match(source("asks/AskView.tsx"), /!isOwnPart\(p\) && !drawsCardApproval\(p\)\)\.map/);
  // Drawn only while the hub says its cards are on (the Dark-Merge gate): never by the ask's shape alone.
  assert.match(source("chat/cardsData.ts"), /drawsCardApproval = \(part: unknown\): boolean => isCardApprovalPart\(part\) && cardsOnHub\(\);/);
  assert.match(source("chat/cardsData.ts"), /approveShare\([^)]*\): Promise<void> \{\s*if \(cardsOff\(\)\) return refused\(\);/);
  for (const f of ["asks/AskCard.tsx", "asks/AskView.tsx", "chat/InAppChat.tsx"]) assert.ok(source(f).includes("drawsCardApproval") && !source(f).includes("isCardApprovalPart"), f);
});

const raise = (app, thread, member, opts) => {
  execFileSync(HUB, ["cmd", "ask.raise", J({ thread, to: member, ...approvalAsk(opts) }), "--as-thread-id", thread, "--data", app.hub]);
  return rows(app).filter((a) => a.thread === thread).at(-1).id;
};
/** The hub's own row of a share's approval, as its gate keeps one: the ask is then the gate's, end to end. */
const own = (app, ask, thread, terms) => {
  const db = new DatabaseSync(join(app.hub, "cards", "cards.db"));
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.prepare("INSERT INTO card_approval (ask, thread, terms_sha256, used_by, created_at, asked) VALUES (?, ?, 'digest', NULL, 1, ?)").run(ask, thread, J(terms));
  } finally {
    db.close();
  }
};
const kept = (app, ask) => {
  const db = new DatabaseSync(join(app.hub, "cards", "cards.db"), { readOnly: true });
  try {
    return db.prepare("SELECT password_hash, password_command FROM card_approval WHERE ask = ?").get(ask);
  } finally {
    db.close();
  }
};
const rows = (app) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind: "ask" }), "--data", app.hub]).toString()).result.map((x) => x.row);

test("in the live app: a share's own terms and password in Inbox, sent by Enter to the hub, and Allow once in the chat", { timeout: 180_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const member = await app.run(`__pill.the().status.member`);
    const made = await app.run(`__pill.the().send("thread.create", { title: "Assistant", harness: "claude-code" }).answer`);
    const thread = made.output.row.id;
    const ask = raise(app, thread, member, { project: false });
    const button = (root, word) => `[...document.querySelectorAll(${J(root)} + ' .capr .u-btn')].find((b) => b.textContent.trim() === ${J(word)})`;
    const type = (root, words) => app.run(`(() => { const i = document.querySelector(${J(root)} + ' .capr input'); i.focus(); i.value = ${J(words)}; i.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`);
    const state = () => rows(app).find((a) => a.id === ask);

    // This demo hub does not say its cards are on: the ask is the plain choice it always was, here and in the chat.
    await app.run(`__pill.go({ project: null, screen: { kind: "needs", ask: ${J(ask)} } })`);
    await app.until(`document.querySelectorAll('.main.akv .aop input').length >= 4`, 30_000);
    assert.equal(await app.run(`!!document.querySelector('.capr')`), false);

    // On, but the hub does not own the ask (it came by ask.raise): its buttons, with no password field.
    await app.run(`__pill.inApp.cards({ cards: [] })`);
    await app.until(`!!document.querySelector('.main.akv .capr[data-terms="none"] .u-btn')`, 10_000);
    assert.equal(await app.run(`!!document.querySelector('.main.akv .capr input')`), false);
    const why = () => app.run(`document.querySelector('.main.akv .akl')?.innerText.includes('An agent wants to share') ?? false`);
    const question = () => app.run(`document.querySelector('.main.akv .akq-h > .akv-q').getBoundingClientRect().width > 1`);
    assert.deepEqual([await why(), await question()], [true, true], "no terms of the hub's to draw: the ask's own words stand");

    // The gate's own ask: its terms and its field, whatever the ask's words say of them.
    own(app, ask, thread, approvalTerms({ title: "January payroll", days: null }));
    await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
    await app.until(`!document.querySelector('.capr')`, 10_000);
    await app.run(`__pill.go({ project: null, screen: { kind: "needs", ask: ${J(ask)} } })`);
    await app.until(`!!document.querySelector('.main.akv .capr[data-terms="ready"] input[type="password"]')`, 30_000);
    const facts = (root) => app.run(`[...document.querySelectorAll(${J(root)} + ' .capr .nip-kv > div')].map((d) => [...d.children].map((c) => c.textContent.trim()).join(' '))`);
    // Said once: the hub's rows and one line, never its paragraph for the same terms too.
    assert.deepEqual([await why(), await question()], [false, false]);
    const note = () => app.run(`document.querySelector('.main.akv .iac-share-note').textContent.trim()`);
    assert.equal(await note(), "Anyone with the link can open it \u00b7 not end-to-end encrypted");
    assert.deepEqual(await facts(".main.akv"), ["Card January payroll", "Type Stat", "Expires Never", "Password None", "Link preview Shown"]);
    assert.equal(await app.run(`document.querySelectorAll('.main.akv .aop').length`), 0, "no second list of the options");
    const enter = async () => {
      for (const kind of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type: kind, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    };
    await new Promise((r) => setTimeout(r, 900));
    // Enter with no password, or one too short, answers nothing.
    await type(".main.akv", "");
    await enter();
    await type(".main.akv", "abc");
    await app.until(`${button(".main.akv", "Allow once")}.disabled`, 5_000);
    assert.equal(await app.run(`${button(".main.akv", "Decline")}.disabled`), false, "a no needs no password");
    await enter();
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(state().state, "open");
    await type(".main.akv", "open sesame");
    await app.until(`!${button(".main.akv", "Allow once")}.disabled`, 5_000);
    assert.deepEqual((await facts(".main.akv")).slice(3), ["Password Set by you", "Link preview Hidden"]);
    assert.equal(await note(), "Anyone with the link and password can open it \u00b7 not end-to-end encrypted");
    // Show, then Hide: the words stay as typed, and the caret stays in the field.
    // Its name says what a press does; never a pressed state beside it, which would read as the other way round.
    const eye = () => app.run(`(() => { const b = document.querySelector('.main.akv .capr .u-reveal-b'), i = document.querySelector('.main.akv .capr input'); return [b.getAttribute('aria-label'), b.hasAttribute('aria-pressed'), i.type, i.value]; })()`);
    const press = async () => {
      const at = await app.run(`(() => { const r = document.querySelector('.main.akv .capr .u-reveal-b').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
    };
    assert.deepEqual(await eye(), ["Show password", false, "password", "open sesame"]);
    await press();
    await app.until(`document.querySelector('.main.akv .capr input').type === 'text'`, 5_000);
    assert.deepEqual(await eye(), ["Hide password", false, "text", "open sesame"]);
    assert.equal(await app.run(`document.activeElement === document.querySelector('.main.akv .capr input')`), true);
    await press();
    await app.until(`document.querySelector('.main.akv .capr input').type === 'password'`, 5_000);
    assert.deepEqual(await eye(), ["Show password", false, "password", "open sesame"]);
    await enter();
    for (let i = 0; i < 50 && state().state === "open"; i++) await new Promise((r) => setTimeout(r, 200));
    const taken = state();
    assert.deepEqual([taken.state, taken.parts[0].answer.value, taken.parts[0].answer.through], ["answered", { kind: "chosen", options: ["allow_once"] }, "web"]);
    const guard = kept(app, ask);
    assert.match(guard.password_hash, /^\$argon2id\$/);
    assert.match(guard.password_command, /^card-approve:/);
    assert.ok(!J(rows(app)).includes("open sesame"));
    assert.equal(await app.run(`[localStorage, sessionStorage].some((s) => Object.keys(s).some((k) => (s.getItem(k) ?? '').includes('open sesame')))`), false);

    // The In-app chat on that thread: a share's ask in a bubble, named as the hub names its card; answered here it
    // leaves a line in its place.
    const next = raise(app, thread, member, { project: false, title: "Nothing much" });
    const now = Date.now();
    await app.run(`__pill.inApp.standIn(${J({ feed: { rev: 1, thread, typing: false, reactions: {}, messages: [{ message_id: "m1", side: "out", text: "Send Lina the payroll", at: now - 120_000, read_at: now - 110_000 }] } })})`);
    await app.run(`__pill.go({ project: null, screen: { kind: "in-app" } })`);
    // The chat is open as the gate raises it: drawn before the hub keeps its terms, it asks again and has them.
    await app.until(`document.querySelector('.iac-appr .capr')?.dataset.terms === "loading"`, 20_000);
    own(app, next, thread, approvalTerms());
    await app.until(`!!document.querySelector('.iac-appr .capr[data-terms="ready"] input[type="password"]')`, 20_000);
    assert.equal(await app.run(`document.querySelector('.iac-appr .iac-card-t').textContent.trim()`), `Share "December payroll" as a public link?`, "the hub's title, never the ask's");
    assert.deepEqual(await facts(".iac-appr"), ["Type Stat", "Expires In 7 days", "Password None", "Link preview Shown"]);
    await app.run(`(${button(".iac-appr", "Allow once")}.click(), true)`);
    await app.until(`!document.querySelector('.iac-appr') && [...document.querySelectorAll('.iac-stamp')].some((p) => p.textContent === 'Allowed once')`, 15_000);
    // The line is drawn as it is pressed, before the hub has the answer.
    const inChat = () => rows(app).find((a) => a.id === next);
    for (let i = 0; i < 50 && inChat().state === "open"; i++) await new Promise((r) => setTimeout(r, 200));
    const answered = inChat();
    assert.deepEqual([answered.state, answered.parts[0].answer.value], ["answered", { kind: "chosen", options: ["allow_once"] }]);
    assert.equal(kept(app, next).password_hash, null);
  } finally {
    await app.close();
  }
});

test("in the live app: a change to a link that is out says so in Inbox, in its thread and in the chat, and Decline says it stays out", { timeout: 180_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const member = await app.run(`__pill.the().status.member`);
    const made = await app.run(`__pill.the().send("thread.create", { title: "Assistant", harness: "claude-code" }).answer`);
    const thread = made.output.row.id;
    await app.run(`__pill.inApp.cards({ cards: [] })`);
    // Any read of cards has the hub open its own store of them, which `own` writes into.
    await app.run(`__pill.the().read("cards.list", { assistant: true }).then(() => true)`);
    const ask = raise(app, thread, member, { project: false, live: true });
    own(app, ask, thread, approvalTerms({ live: true }));
    const drawn = (root) =>
      app.run(`(() => {
        const el = document.querySelector(${J(root)} + ' .capr'), pairs = (sel) => [...el.querySelectorAll(sel + ' > div')].map((d) => [...d.children].map((c) => c.textContent.trim()).join(' '));
        const said = [...el.querySelectorAll('.nip-acts .u-btn')].map((b) => [b.textContent.trim(), document.getElementById(b.getAttribute('aria-describedby') ?? '')?.textContent ?? '']);
        return { status: pairs('.nip-kv')[0], does: pairs('.capr-does'), said };
      })()`);
    const want = {
      status: "Status Already public",
      does: ["Always in Assistant Approves future public cards", "Keep in-app Agent takes the link down", "Decline Link stays public"],
      said: [["Allow once", ""], ["Always in Assistant", "Approves future public cards"], ["Keep in-app", "Agent takes the link down"], ["Decline", "Link stays public"]],
    };
    const title = 'Change the public link of "December payroll"?';
    await app.run(`__pill.go({ project: null, screen: { kind: "needs", ask: ${J(ask)} } })`);
    await app.until(`!!document.querySelector('.main.akv .capr[data-terms="ready"]')`, 30_000);
    assert.deepEqual(await drawn(".main.akv"), want);
    assert.ok(await app.run(`document.querySelector('.main.akv').innerText.includes(${J(title)})`), "the page is titled as a change");
    await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(thread)} } })`);
    await app.until(`!!document.querySelector('.th article.ask .capr[data-terms="ready"]')`, 30_000);
    assert.deepEqual(await drawn(".th article.ask"), want);
    assert.ok(await app.run(`document.querySelector('.th article.ask h3').innerText.includes(${J(title)})`));
    const now = Date.now();
    await app.run(`__pill.inApp.standIn(${J({ feed: { rev: 1, thread, typing: false, reactions: {}, messages: [{ message_id: "m1", side: "out", text: "Make the link last longer", at: now - 120_000, read_at: now - 110_000 }] } })})`);
    await app.run(`__pill.go({ project: null, screen: { kind: "in-app" } })`);
    await app.until(`!!document.querySelector('.iac-appr .capr[data-terms="ready"]')`, 20_000);
    assert.deepEqual(await drawn(".iac-appr"), want);
    assert.equal(await app.run(`document.querySelector('.iac-appr .iac-card-t').textContent.trim()`), title);
    // On phones, a narrow one too: every value on one edge, and a note that wraps leaves no word alone on its last line.
    for (const width of [390, 360, 320]) {
      await app.send("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 2, mobile: true });
      // The window has its new width before the app hears of it: until it has the phone's frame, the desk's is what is measured.
      await app.until(`innerWidth === ${width} && !!document.querySelector('.app.phn .iac-appr .capr[data-terms="ready"]')`, 10_000);
      const set = await app.run(`(() => {
        const el = document.querySelector('.iac-appr .capr'), dds = [...el.querySelectorAll('.nip-kv dd, .capr-does dd')];
        const lines = (dd) => { const t = dd.firstChild, tops = []; for (const m of t.data.matchAll(/\\S+/g)) { const r = document.createRange(); r.setStart(t, m.index); r.setEnd(t, m.index + m[0].length); const top = Math.round(r.getBoundingClientRect().top); tops.at(-1)?.top === top ? tops.at(-1).words.push(m[0]) : tops.push({ top, words: [m[0]] }); } return tops.map((l) => l.words.join(' ')); };
        const wide = el.getBoundingClientRect().right;
        return { edges: new Set(dds.map((d) => Math.round(d.getBoundingClientRect().left))).size, notes: [...el.querySelectorAll('.capr-does dd')].map(lines), past: dds.filter((d) => d.getBoundingClientRect().right > wide + 1).length };
      })()`);
      assert.deepEqual([set.edges, set.past], [1, 0], `${width}: ${J(set)}`);
      for (const note of set.notes) assert.ok(note.length === 1 || note.at(-1).includes(" "), `${width}: ${J(note)}`);
      if (width === 390) assert.ok(set.notes.every((n) => n.length === 1), `${width}: each on one line ${J(set.notes)}`);
    }
    await app.run(`([...document.querySelectorAll('.iac-appr .u-btn')].find((b) => b.textContent.trim() === 'Decline').click(), true)`);
    await app.until(`!document.querySelector('.iac-appr') && [...document.querySelectorAll('.iac-stamp')].some((p) => p.textContent === 'Declined \u00b7 link still public')`, 15_000);
  } finally {
    await app.close();
  }
});
