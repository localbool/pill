// pill.link cards in a thread's words (`[[pill:card:crd_…]]`), on the real hub, in Chrome: what a screen draws by what its
// hub's welcome said (`feat:pill_link_cards`). One page and one card the hub keeps, as the hub goes from Stable to Redpill:
//   Stable         the words as they were written, the member's and the agent's, and no `cards.*` read sent.
//   no welcome     opened cold with its hub away, from the page's kept copy: a quiet place where each card is named, never
//                  the bare token, and no `cards.*` read sent. Then the hub is back, and each place is what it says.
//   Redpill        the card itself, read from the hub (`cards.get`).
// And a Stable hub told to by name (`PILL_HUB_FEATURES`), as a review hub is; with `cards_ux_v2`, in the second design.
//
//   CHROME=… node --test test/cards-live.test.mjs   (needs pill/target/release/pill-hub and a vite build)

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const CARD = "crd_01JD0000000000000000000001";
const TOKEN = `[[pill:card:${CARD}]]`;
const STABLE = "0.1.1+abc123";
const REDPILL = "0.1.1-redpill.48+abc123";
const skip = !process.env.CHROME && "CHROME is not set";

/** The app on a demo hub started with `env` more. */
async function appOn(t, env) {
  const had = process.env.PILL_DEMO_HUB_ENV;
  process.env.PILL_DEMO_HUB_ENV = J(env);
  try {
    return await openApp({ width: 1440, height: 900, restartable: true, signal: t.signal });
  } finally {
    if (had === undefined) delete process.env.PILL_DEMO_HUB_ENV;
    else process.env.PILL_DEMO_HUB_ENV = had;
  }
}

/** Every read the page sends is noted from its first moment, whatever sends it. */
const NOTE_READS = `(() => { globalThis.__asked = []; const t = setInterval(() => { const p = globalThis.__pill?.the?.(); if (!p) return; clearInterval(t); const read = p.read; p.read = (name, ...rest) => { globalThis.__asked.push(name); return read.call(p, name, ...rest); }; }, 0); })()`;

/** A thread whose member and agent each name a card on a line of its own, and that card, kept by the hub itself. */
async function seed(app) {
  await app.until("typeof __pill !== 'undefined' && __pill.the().status.caughtUp === true", 30_000);
  const member = await app.run("__pill.the().status.member");
  const thread = (await app.run(`__pill.the().send("thread.create", { title: "Weight", harness: "claude-code" }).answer`)).output.row.id;
  // The hub opens its cards as they are first asked for.
  await app.run(`__pill.the().read("cards.list", { assistant: true }).then(() => true)`);
  const now = Date.now();
  const card = {
    id: CARD, token: "AAAAAAAAAAAAAAAAAAAAAA", version: 1, project: null, thread, created_by: { kind: "thread", thread }, created_at: now, updated_at: now,
    payload: { kind: "structured", template: "stat", title: "Weight now", subtitle: null, summary: null, data: { value: 81.4, unit: "kg" }, accent: null },
    visibility: "in_app_only", og_mode: "rich", password_hash: null, password_epoch: 0, expires_at: null, revoked_at: null,
  };
  const db = new DatabaseSync(join(app.hub, "cards", "cards.db"));
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.prepare("INSERT INTO card (id, token, project, thread, updated_at, body) VALUES (?, ?, NULL, ?, ?, ?)").run(card.id, card.token, thread, now, J(card));
  } finally {
    db.close();
  }
  const entries = [
    { kind: "message", from: { kind: "member", member }, text: `Keep this one here:\n\n${TOKEN}\n\nHow is it going?` },
    { kind: "text", text: `Down a little.\n\n${TOKEN}\n\nThat is this month.` },
  ];
  const said = await fetch(`http://127.0.0.1:${app.port}/__demo/say`, { method: "POST", body: J({ thread, entries }) }).then((r) => r.json());
  assert.ok(said.ok, J(said));
  await app.send("Page.addScriptToEvaluateOnNewDocument", { source: NOTE_READS });
  return thread;
}

const open = (app, thread) => app.run(`(__pill.go({ project: null, screen: { kind: "thread", id: ${J(thread)} } }), true)`);

/** The thread's two messages as drawn: cards, places held for one, bare tokens; and the cards reads sent. */
const seen = (app) =>
  app.run(`(() => {
    const th = document.querySelector('.th'), n = (sel) => th.querySelectorAll(sel).length;
    return { cards: n('.tcard [data-card=${J(CARD)}]'), held: n('.tcard[data-card-waiting=${J(CARD)}] .iac-card[aria-busy="true"]'), tokens: th.innerText.split(${J(TOKEN)}).length - 1, words: ['Keep this one here:', 'How is it going?', 'Down a little.', 'That is this month.'].every((w) => th.innerText.includes(w)), reads: (globalThis.__asked ?? []).filter((r) => r.startsWith('cards.')) };
  })()`);
const count = (sel) => `(document.querySelector('.th')?.querySelectorAll(${J(sel)}).length ?? 0)`;
const DRAWN = `${count(`.tcard [data-card="${CARD}"]`)} === 2`;
const HELD = `${count(`.tcard[data-card-waiting="${CARD}"]`)} === 2`;
const BARE = `(document.querySelector('.th')?.innerText.split(${J(TOKEN)}).length ?? 0) === 3`;

/** The page opened anew while its hub is away (as one updating is), back in a while serving `version`. */
async function openedCold(app, version) {
  // What the page keeps on the device is written up to a second after it changes (the engine's `saveEvery`).
  await new Promise((r) => setTimeout(r, 2_500));
  const away = await fetch(`http://127.0.0.1:${app.port}/__demo/update`, { method: "POST", body: J({ app_version: version, hold_ms: 15_000 }) }).then((r) => r.json());
  assert.ok(away.ok);
  await app.send("Page.reload");
  await app.until(`globalThis.__asked && typeof __pill !== 'undefined' && ${HELD}`, 14_000).catch(async (e) => {
    throw new Error(`${e.message}\n${J(await app.run("({ hash: location.hash, status: globalThis.__pill?.the?.()?.status ?? null, page: document.body.innerText.slice(0, 600) })"))}`);
  });
  assert.equal(await app.run("__pill.the().status.features === undefined"), true, "no welcome yet");
  assert.deepEqual(await seen(app), { cards: 0, held: 2, tokens: 0, words: true, reads: [] }, "a quiet place for each, no bare token, nothing asked");
}

test("a thread's words that name a card: as written on Stable, a quiet place before any welcome, the card on Redpill", { skip, timeout: 240_000 }, async (t) => {
  const app = await appOn(t, {});
  try {
    const thread = await seed(app);
    const plain = { cards: 0, held: 0, tokens: 2, words: true, reads: [] };
    await app.send("Page.reload");
    await app.until("globalThis.__asked && typeof __pill !== 'undefined' && __pill.the().status.caughtUp === true", 30_000);
    await open(app, thread);
    await app.until(BARE, 30_000);
    assert.equal(await app.run("__pill.the().status.features.includes('feat:pill_link_cards')"), false);
    assert.deepEqual(await seen(app), plain, "a Stable hub: the words, and no cards read");

    // Cold, its hub away; back as it was, Stable.
    await openedCold(app, STABLE);
    await app.until(BARE, 60_000);
    assert.deepEqual(await seen(app), plain, "the welcome says no cards: the words again");

    // Cold again; back as a Redpill hub.
    await openedCold(app, REDPILL);
    await app.until(DRAWN, 60_000);
    assert.equal(await app.run("__pill.the().status.features.includes('feat:pill_link_cards')"), true);
    const on = await seen(app);
    assert.deepEqual({ ...on, reads: [...new Set(on.reads)] }, { cards: 2, held: 0, tokens: 0, words: true, reads: ["cards.get"] }, "the card, from the hub");
    assert.ok(await app.run(`document.querySelector('.th .tcard').innerText.includes('Weight now')`));
  } finally {
    await app.close();
  }
});

test("a Stable hub told to by name (PILL_HUB_FEATURES) draws the card", { skip, timeout: 120_000 }, async (t) => {
  const app = await appOn(t, { PILL_HUB_FEATURES: "pill_link_cards" });
  try {
    const thread = await seed(app);
    await open(app, thread);
    await app.until(DRAWN, 30_000);
    const { cards, held, tokens, words } = await seen(app);
    assert.deepEqual({ cards, held, tokens, words }, { cards: 2, held: 0, tokens: 0, words: true });
    assert.deepEqual(await app.run(`({ v2: ${count(".iac-card.v2")}, first: ${count(".tcard .iac-qc")} })`), { v2: 0, first: 2 }, "in today's design, where the hub says no other");
  } finally {
    await app.close();
  }
});

test("a hub that says cards_ux_v2 too draws the card in its second design, read from the hub", { skip, timeout: 120_000 }, async (t) => {
  const app = await appOn(t, { PILL_HUB_FEATURES: "pill_link_cards,cards_ux_v2" });
  try {
    const thread = await seed(app);
    await open(app, thread);
    await app.until(DRAWN, 30_000);
    assert.equal(await app.run("__pill.the().status.features.includes('feat:cards_ux_v2')"), true);
    assert.deepEqual(await app.run(`({ v2: ${count(".tcard .iac-card.v2 .c2-fig")}, first: ${count(".tcard .iac-qc")} })`), { v2: 2, first: 0 });
  } finally {
    await app.close();
  }
});
