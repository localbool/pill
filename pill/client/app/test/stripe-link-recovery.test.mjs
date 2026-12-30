// A Link spend the member said no to, that Link let through all the same, in the real app on a real hub: its page still
// opens it in Link and checks it again, and never takes a second answer. A check that fails says so on the page; one that
// finds it not cancelled leaves it as it is; one that finds it cancelled is read from the hub's record at once, and the
// two buttons go. Beside it, the thread's card of a held one: its chips and quiet buttons are told apart from the card.
// And the page left open while the hub hears what Link did: it says so by itself, with a notice in the Inbox until Link
// cancels the payment.
//
// No Link account is ever reached. In the first, the first check is the hub's own (no machine keeps the account, so it is
// refused); what the later two say, and what the record then says of the ask, is stood in on the sync worker's line. In
// the second nothing is stood in: the hub's demo seat says what became of the payment, and the record, the line and the
// page do the rest.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { openApp } from "./browser.mjs";
import { HUB, cmd, rows } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const REQUEST = "lsrq_9RecoverExample";

/** While `__link` is set, a check answers with it; once it says `over`, the record's ask holds no reason any more. One that
 *  `waits` answers when the test calls `__answer`. */
const LINK_STUB = `(() => {
  const reads = new Set();
  const Real = globalThis.Worker;
  globalThis.__checks = [];
  globalThis.__answers = 0;
  globalThis.Worker = class extends Real {
    constructor(...a) {
      super(...a);
      this.addEventListener("message", (ev) => {
        const d = ev.data;
        if (d?.op !== "reply" || !reads.delete(d.req) || !globalThis.__link?.over) return;
        for (const row of d.value?.rows ?? []) for (const p of row.parts ?? []) {
          if (p.spec?.spend_request_id !== ${J(REQUEST)}) continue;
          p.spec.approval_status = "canceled";
          delete p.spec.next_action;
        }
      });
    }
    postMessage(m, ...rest) {
      if (m?.op === "get" && m.ask?.name === "record.rows") reads.add(m.req);
      if (m?.op === "cmd" && m.name === "ask.answer") globalThis.__answers++;
      if (m?.op === "cmd" && m.name === "integration.spend_check") {
        globalThis.__checks.push(m.args);
        const says = globalThis.__link;
        if (says) {
          const output = { kind: "integration_spend_checked", spend_request_id: ${J(REQUEST)}, approval_status: says.over ? "canceled" : "requires_action", settled: !!says.over };
          const answer = () => this.dispatchEvent(new MessageEvent("message", { data: { op: "answer", answer: { id: m.id, ok: true, rev: 0, output } } }));
          if (says.waits) globalThis.__answer = answer;
          else setTimeout(answer, 50);
          return;
        }
      }
      return super.postMessage(m, ...rest);
    }
  };
})();`;

function raised(hub, thread, title, request, kind) {
  const spec = { id: "spend", kind: "spend", vendor: "Corner Catering", item: "Lunch for ten", amount: 14000, currency: "usd", how_often: "once", integration_id: "stripe-link", approval_url: `https://app.link.com/spend-requests/${request}`, spend_request_id: request, approval_status: "requires_action", next_action: { kind, display_message: "Check the payment in Link." } };
  execFileSync(HUB, ["cmd", "ask.raise", J({ thread, title, context: "This thread asked to pay with Stripe Link.", parts: [spec], blocking: false }), "--as-hub", "--data", hub], { stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 });
  const ask = rows(hub, "ask").find((a) => a.title === title);
  assert.ok(ask, `${title} raised`);
  return ask.id;
}

/** The hub takes a no to Link itself, and Link is not on the test's machine: once it has said so on the ask, nothing it writes
 *  comes after what the test does. */
async function notHeard(hub, ask) {
  const until = Date.now() + 30_000;
  while (rows(hub, "ask").find((a) => a.id === ask)?.parts[0].spec.next_action?.kind !== "cancel_unconfirmed") {
    assert.ok(Date.now() < until, "the hub said that Link did not confirm it");
    await new Promise((done) => setTimeout(done, 200));
  }
}

for (const [view, width, height] of [["desktop", 1440, 900], ["phone", 390, 844]]) {
  test(`a denied spend Link did not cancel is looked at and checked again, never answered again (${view})`, { timeout: 240_000 }, async (t) => {
    const app = await openApp({ width, height, plugins: true, signal: t.signal });
    try {
      const hub = app.hub;
      const project = app.world.projects[0];
      cmd(hub, "thread.create", { project, title: "Book the lunch" });
      const thread = rows(hub, "thread").find((t) => t.title === "Book the lunch").id;
      const denied = raised(hub, thread, "Pay 140.00 USD to Corner Catering", REQUEST, "not_cancelled");
      raised(hub, thread, "Pay 140.00 USD to Corner Catering again", "lsrq_9HeldExample", "terms_changed");
      cmd(hub, "ask.answer", { ask: denied, part: "spend", value: { kind: "no" }, through: "the app" });
      assert.equal(rows(hub, "ask").find((a) => a.id === denied).state, "answered");

      await app.send("Page.addScriptToEvaluateOnNewDocument", { source: LINK_STUB });
      await app.send("Page.navigate", { url: "about:blank" });
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/#/inbox/${denied}` });
      const spa = `document.querySelector('.main.akv .spa[data-request-id="${REQUEST}"]')`;
      const buttons = () => app.run(`[...(${spa}?.querySelectorAll('button') ?? [])].map((b) => [b.textContent.trim(), b.disabled])`);
      const press = () => app.run(`(() => { const b = [...${spa}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Check status' && !b.disabled); b?.click(); return !!b; })()`);
      const says = (words) => `[...document.querySelectorAll('.u-toast-card')].some((t) => t.textContent.includes(${J(words)}))`;
      await app.until(`!!${spa}`, 30_000);
      assert.deepEqual(await buttons(), [["Open in Link", false], ["Check status", false]], "to look and to check, and nothing to answer");
      assert.match(await app.run(`${spa}.textContent`), /Denied.*Approved in Link.*Not cancelled/s);
      assert.equal(await app.run(`${spa}.textContent.includes('Check the payment in Link.')`), false, "its heading and its button say so already");
      assert.deepEqual(await app.run(`[...${spa}.querySelectorAll('.slink-fault')].map((c) => c.textContent.trim())`), ["Not cancelled"], "the one loud word");

      // The hub's own answer: it cannot check it, and the page says so.
      assert.ok(await press());
      await app.until(`!!${spa}?.querySelector('.spa-why')?.textContent.trim()`, 30_000);
      assert.deepEqual(await buttons(), [["Open in Link", false], ["Check status", false]]);

      // Still not cancelled: told so, and left as it is.
      await app.run(`(globalThis.__link = {}, true)`);
      assert.ok(await press());
      await app.until(says("Checked"), 15_000);
      assert.deepEqual(await buttons(), [["Open in Link", false], ["Check status", false]]);
      assert.equal(await app.run(`!!${spa}.querySelector('.spa-why')`), false, "the last failure goes with a check that ran");

      // Cancelled now: read again at once, and nothing is left to do.
      await app.run(`(globalThis.__link = { over: true }, true)`);
      assert.ok(await press());
      await app.until(`!!${spa} && !${spa}.querySelector('button') && !${spa}.querySelector('.spa-step')`, 15_000);
      assert.deepEqual(await app.run(`[...${spa}.querySelectorAll('.u-chip')].map((c) => c.textContent.trim())`), ["Cancelled"], "said once");
      assert.deepEqual(await app.run(`[globalThis.__checks.length, globalThis.__answers]`), [3, 0], "three checks, and no second answer");
      assert.equal(rows(hub, "ask").find((a) => a.id === denied).parts[0].answer.value.kind, "no");

      // In the thread, a held one's card: every pill has a fill of its own.
      await app.run(`__pill.go({ project: ${J(project)}, screen: ${J({ kind: "thread", id: thread })} })`);
      const card = `document.querySelector('.spa.spa-inl[data-request-id="lsrq_9HeldExample"]')`;
      await app.until(`!!${card}`, 30_000);
      assert.match(await app.run(`${card}.textContent`), /Not confirmed.*Approved in Link.*Amount or currency changed/s);
      const flat = await app.run(`(() => {
        const c = ${card};
        const fill = (e) => { for (; e; e = e.parentElement) { const b = getComputedStyle(e).backgroundColor; if (b && b !== 'transparent' && !/, 0\\)$/.test(b)) return b; } return ''; };
        const under = fill(c);
        return [...c.querySelectorAll('.u-chip, .u-btn')].filter((e) => e.getClientRects().length && fill(e) === under).map((e) => e.textContent.trim());
      })()`);
      assert.deepEqual(flat, [], "none is the card's own tone");
    } finally {
      await app.close();
    }
  });
}

// One whose cancel Link did not confirm: a check may finish the no, so that is the filled button, and Link's page, where it
// could still be approved, the quiet one. In Dark on a desktop and in Light on a phone.
for (const [view, width, height, mode] of [["desktop, Dark", 1440, 900, "ink"], ["phone, Light", 390, 844, "paper"]]) {
  test(`a denied spend whose cancel is not confirmed is checked again first, and says so while it is not (${view})`, { timeout: 240_000 }, async (t) => {
    const app = await openApp({ width, height, plugins: true, signal: t.signal });
    try {
      const hub = app.hub;
      cmd(hub, "thread.create", { project: app.world.projects[0], title: "Book the lunch" });
      const thread = rows(hub, "thread").find((t) => t.title === "Book the lunch").id;
      const ask = raised(hub, thread, "Pay 140.00 USD to Corner Catering", REQUEST, "cancel_unconfirmed");
      cmd(hub, "ask.answer", { ask, part: "spend", value: { kind: "no" }, through: "the app" });
      await app.send("Page.addScriptToEvaluateOnNewDocument", { source: LINK_STUB });
      await app.send("Page.navigate", { url: "about:blank" });
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/inbox/${ask}` });
      const spa = `document.querySelector('.main.akv .spa[data-request-id="${REQUEST}"]')`;
      await app.until(`!!${spa}?.querySelector('.spa-acts .u-btn') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
      const buttons = () => app.run(`[...${spa}.querySelectorAll('.spa-acts .u-btn')].map((b) => b.textContent.trim() + (b.classList.contains('pri') ? '*' : ''))`);
      assert.deepEqual(await buttons(), ["Check status*", "Open in Link"]);
      const press = () => app.run(`(() => { const b = ${spa}.querySelector('.spa-acts .u-btn.pri'); if (b.disabled) return false; b.click(); return true; })()`);
      const toasts = () => app.run(`[...document.querySelectorAll('.u-toast-card')].map((t) => t.textContent)`);
      const says = (words) => `[...document.querySelectorAll('.u-toast-card')].some((t) => t.textContent.includes(${J(words)}))`;

      // While it checks: the spinner is seen on the filled button, and neither button moves or changes its width.
      const places = () => app.run(`[...${spa}.querySelectorAll('.spa-acts .u-btn')].map((b) => { const r = b.getBoundingClientRect(); return [r.left, r.width]; })`);
      const before = await places();
      await app.run(`(globalThis.__link = { waits: true }, true)`);
      assert.ok(await press());
      await app.until(`!!${spa}.querySelector('.u-btn.pri[aria-busy="true"] .u-spin') && !!globalThis.__answer`, 15_000);
      assert.deepEqual(await places(), before, "nothing moves under the pointer");
      const drawn = await app.run(`(() => {
        const b = ${spa}.querySelector('.u-btn.pri'), s = b.querySelector('.u-spin'), i = s.querySelector('i');
        const [at, over] = [b.getBoundingClientRect(), s.getBoundingClientRect()];
        return {
          ink: getComputedStyle(i).borderTopColor, words: getComputedStyle(b).color, fill: getComputedStyle(b).backgroundColor,
          said: getComputedStyle(b.querySelector('.spa-check-w')).visibility,
          off: Math.abs(at.left + at.width / 2 - over.left - over.width / 2),
        };
      })()`);
      assert.notEqual(drawn.ink, drawn.fill, "the spinner is not the button's own fill");
      assert.equal(drawn.ink, drawn.words, "it is in the button's ink");
      assert.equal(drawn.said, "hidden", "in place of its words");
      assert.ok(drawn.off < 1, `in the middle of the button: ${drawn.off}`);

      // Link still did not say: never told that it was checked.
      await app.run(`(globalThis.__answer(), true)`);
      await app.until(says("Not confirmed yet"), 15_000);
      assert.equal((await toasts()).some((words) => words.includes("Checked")), false, "nobody could check it");
      assert.deepEqual(await buttons(), ["Check status*", "Open in Link"]);

      // Cancelled there now.
      await app.run(`(globalThis.__link = { over: true }, true)`);
      await app.until(`!${spa}.querySelector('.u-btn.pri').disabled`, 15_000);
      assert.ok(await press());
      await app.until(says("Checked"), 15_000);
      await app.until(`!!${spa} && !${spa}.querySelector('button')`, 15_000);
      assert.deepEqual(await app.run(`[globalThis.__checks.length, globalThis.__answers]`), [2, 0], "two checks, and no second answer");
    } finally {
      await app.close();
    }
  });
}

test("a denied spend's open page says what Link did as the hub hears it, and the Inbox says one was not cancelled until it is", { timeout: 240_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, plugins: true, signal: t.signal });
  try {
    const hub = app.hub;
    const project = app.world.projects[0];
    const seat = (name, args) => execFileSync(HUB, ["cmd", name, J(args), "--as-hub", "--data", hub], { stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 });
    cmd(hub, "thread.create", { project, title: "Print the badges" });
    const thread = rows(hub, "thread").find((t) => t.title === "Print the badges").id;
    const request = "lsrq_9LiveExample";
    const title = "Pay 86.00 USD to Lakeside Print";
    const spec = { id: "spend", kind: "spend", vendor: "Lakeside Print", item: "Forty badges", amount: 8600, currency: "usd", how_often: "once", integration_id: "stripe-link", approval_url: `https://app.link.com/spend-requests/${request}`, spend_request_id: request, approval_status: "pending_approval" };
    seat("ask.raise", { thread, title, context: "This thread asked to pay with Stripe Link.", parts: [spec], blocking: false });
    const ask = rows(hub, "ask").find((a) => a.title === title).id;
    const became = (approval_status, next_action) => seat("hub.ask_spend_status", { ask, spend_request_id: request, approval_status, ...(next_action ? { next_action } : {}) });
    const notices = () => rows(hub, "notice").filter((n) => n.key === `spend-not-cancelled:${ask}`);
    assert.throws(() => became("canceled"), "the seat says nothing of one the member has not denied");

    await app.run(`(location.hash = ${J(`#/inbox/${ask}`)}, globalThis.__sameLoad = true)`);
    const page = `document.querySelector('.main.akv')`;
    const spa = `${page}?.querySelector('.spa[data-request-id="${request}"]')`;
    const heading = () => app.run(`${page}.querySelector('.akv-q').textContent.trim()`);
    await app.until(`!!${spa}`, 30_000);
    assert.equal(await heading(), "Approve this spend in Link");

    // Denied on another device. The hub takes it to Link and does not hear from it: the page says that alone, to look at there and
    // to check again, and nothing is told in the Inbox.
    cmd(hub, "ask.answer", { ask, part: "spend", value: { kind: "no" }, through: "the app" });
    await notHeard(hub, ask);
    await app.until(`/Denied.*Cancellation not confirmed/s.test(${spa}?.textContent ?? '')`, 30_000);
    assert.equal(await heading(), "Check this spend in Link");
    assert.deepEqual(await app.run(`[...${spa}.querySelectorAll('.u-chip')].map((c) => c.textContent.trim())`), ["Denied", "Cancellation not confirmed"], "never that Link approved it");
    const buttons = () => app.run(`[...${spa}.querySelectorAll('button')].map((b) => b.textContent.trim() + (b.classList.contains('pri') ? '*' : ''))`);
    assert.deepEqual(await buttons(), ["Check status*", "Open in Link"], "a check can finish the no; Link's page could still approve it");
    await app.run(`(globalThis.__check = ${spa}.querySelector('.u-btn.pri'), globalThis.__check.focus(), true)`);
    assert.deepEqual(notices(), []);
    const color = (words) => app.run(`(() => { const chip = [...${spa}.querySelectorAll('.u-chip')].find((c) => c.textContent.trim() === ${J(words)}); const p = document.createElement('i'); p.style.color = 'var(--u-fault)'; chip.append(p); const said = [getComputedStyle(chip).color, getComputedStyle(p).color]; p.remove(); return said; })()`);
    // Not known is no fault, and the member's no is none either: neither word is red.
    for (const words of ["Denied", "Cancellation not confirmed"]) {
      const [said, fault] = await color(words);
      assert.notEqual(said, fault, `${words}: red is a fault's alone`);
    }

    // Link let it through: the page says so, nothing pressed and nothing loaded again.
    assert.throws(() => became("approved"), "and never that it was paid for");
    became("requires_action", { kind: "not_cancelled", display_message: "Check the payment in Link." });
    await app.until(`/Not cancelled/.test(${spa}?.textContent ?? '')`, 15_000);
    assert.equal(await heading(), "Check this spend in Link");
    const [notCancelled, red] = await color("Not cancelled");
    assert.equal(notCancelled, red, "a fault's word is red");
    const [denied, fault] = await color("Denied");
    assert.notEqual(denied, fault, "the member's no is quiet beside it");
    assert.deepEqual(await buttons(), ["Open in Link*", "Check status"], "known to be approved: looked at there first");
    assert.equal(await app.run(`document.activeElement === globalThis.__check && globalThis.__check.textContent.trim() === 'Check status'`), true, "the button they were on keeps the focus");
    assert.deepEqual(notices().map((n) => [n.for_member, n.past ?? false, n.thread]), [[true, false, thread]]);
    await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
    const row = `document.querySelector('.main.akn [data-notice-id="${notices()[0].id}"]')`;
    await app.until(`!!${row}`, 30_000);
    assert.match(await app.run(`${row}.textContent`), /Payment not cancelled in Link.*86\.00 USD requested for Lakeside Print\. You denied it, but Link approved a payment\. Check the amount in Link\./s);
    assert.equal(await app.run(`${row}.textContent.includes('Open in Link')`), false, "the row opens the notice, never Link");

    // Open, going to Link is its one filled button, and its link is drawn once. Dismiss is beside it, quiet.
    await app.run(`(${row}.querySelector('button[data-notice]').click(), true)`);
    const foot = `document.querySelector('.akn-focus .akn-actions')`;
    await app.until(`!!${foot}?.querySelector('a.btn.pri')`, 15_000);
    assert.deepEqual(await app.run(`[...${foot}.querySelectorAll('a, button')].slice(0, 2).map((b) => [b.tagName, b.textContent.trim(), b.classList.contains('pri')])`), [["A", "Open in Link", true], ["BUTTON", "Dismiss", false]]);
    assert.deepEqual(await app.run(`(() => { const a = ${foot}.querySelector('a.btn.pri'); return [a.href, a.target, a.rel, document.querySelectorAll('.akn-focus .rbk-link').length]; })()`), [`https://app.link.com/spend-requests/${request}`, "_blank", "noopener noreferrer", 0]);
    assert.equal(await app.run(`getComputedStyle(${foot}.querySelector('a.btn.pri')).textDecorationLine`), "none", "a button's words, never underlined as a link's");
    // An agent's notice with one link: a card with its address, and Dismiss the filled button.
    cmd(hub, "notice.post", { text: "The proofs are up\n\nLook when you can.", project, links: [{ url: "https://example.com/proofs", title: "Open in Link" }] }, thread);
    const theirs = rows(hub, "notice").find((n) => n.text.startsWith("The proofs are up")).id;
    await app.run(`(location.hash = ${J(`#/inbox/notice/${theirs}`)}, true)`);
    await app.until(`document.querySelectorAll('.akn-focus[data-notice="${theirs}"] .rbk-link').length === 1`, 15_000);
    assert.deepEqual(await app.run(`[...document.querySelectorAll('.akn-focus[data-notice="${theirs}"] .akn-actions .pri')].map((b) => [b.tagName, b.textContent.trim()])`), [["BUTTON", "Dismiss"]]);

    // Cancelled there now: both say it is over.
    await app.run(`(location.hash = ${J(`#/inbox/${ask}`)}, true)`);
    await app.until(`!!${spa}?.querySelector('button')`, 30_000);
    became("canceled");
    await app.until(`!!${spa} && !${spa}.querySelector('button') && /Cancelled/.test(${spa}.querySelector('.spa-amount .u-chip')?.textContent ?? '')`, 15_000);
    assert.equal(await heading(), "Spend in Link");
    assert.equal(await app.run("globalThis.__sameLoad"), true, "the page never loaded again");
    assert.deepEqual(notices().map((n) => n.past), [true]);
    await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
    await app.until(`!!document.querySelector('.main.akn') && !${row}`, 15_000);
  } finally {
    await app.close();
  }
});

// A hub that offers the notice's reply line (`asks_notices_ux_v2`): the same notice, on its page and in its sheet.
for (const d of [
  { name: "a desktop's page", width: 1440, height: 900 },
  { name: "a phone's sheet", width: 390, height: 844, phone: true },
]) {
  test(`the notice of one not cancelled, with a reply line, on ${d.name}: Link is its one filled button till a reply is written`, { timeout: 180_000 }, async (t) => {
    const had = process.env.PILL_DEMO_HUB_ENV;
    process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "asks_notices_ux_v2" });
    const app = await openApp({ width: d.width, height: d.height, plugins: true, signal: t.signal }).finally(() => {
      if (had === undefined) delete process.env.PILL_DEMO_HUB_ENV;
      else process.env.PILL_DEMO_HUB_ENV = had;
    });
    try {
      const hub = app.hub;
      if (d.phone) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      const project = app.world.projects[0];
      const seat = (name, args) => execFileSync(HUB, ["cmd", name, J(args), "--as-hub", "--data", hub], { stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 });
      cmd(hub, "thread.create", { project, title: "Order the lunch" });
      const thread = rows(hub, "thread").find((t) => t.title === "Order the lunch").id;
      const request = "lsrq_9ReplyExample";
      const url = `https://app.link.com/spend-requests/${request}`;
      const title = "Pay 140.00 USD to Corner Catering";
      seat("ask.raise", { thread, title, context: "This thread asked to pay with Stripe Link.", parts: [{ id: "spend", kind: "spend", vendor: "Corner Catering", item: "Lunch for ten", amount: 14000, currency: "usd", how_often: "once", integration_id: "stripe-link", approval_url: url, spend_request_id: request, approval_status: "pending_approval" }], blocking: false });
      const ask = rows(hub, "ask").find((a) => a.title === title).id;
      cmd(hub, "ask.answer", { ask, part: "spend", value: { kind: "no" }, through: "the app" });
      await notHeard(hub, ask);
      seat("hub.ask_spend_status", { ask, spend_request_id: request, approval_status: "requires_action", next_action: { kind: "not_cancelled", display_message: "Check the payment in Link." } });
      const notice = rows(hub, "notice").find((n) => n.key === `spend-not-cancelled:${ask}`).id;

      await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
      if (d.phone) {
        const tab = `[...document.querySelectorAll('.main.akn [role="tab"]')].find((b) => b.textContent.includes('Notices'))`;
        await app.until(`!!${tab}`, 30_000);
        await app.run(`(${tab}.click(), true)`);
      }
      const row = `document.querySelector('.main.akn [data-notice-id="${notice}"] button[data-notice]')`;
      await app.until(`!!${row}`, 30_000);
      await app.run(`(${row}.click(), true)`);
      const foot = d.phone ? `document.querySelector('.u-sheet.mbi-sheet .u-sheet-f')` : `document.querySelector('.akn-focus[data-notice="${notice}"] .akn-bar')`;
      const line = `${foot}?.querySelector('.nc-line textarea')`;
      await app.until(`!!${line} && !!${foot}.querySelector('a[href="${url}"]') && ${foot}.closest('.u-sheet, .akn-focus').getAnimations({ subtree: true }).every((a) => a.playState !== 'running')`, 20_000);
      // As they are read, start to end: every one whole, on one row, inside the foot, none over another.
      const buttons = () => app.run(`(() => {
        const f = ${foot}, box = f.getBoundingClientRect();
        const all = [...f.querySelectorAll('.u-btn, .akn-actions > .btn')].filter((b) => b.getClientRects().length).map((b) => ({ b, r: b.getBoundingClientRect() })).sort((x, y) => x.r.left - y.r.left);
        return {
          words: all.map(({ b }) => b.textContent.trim() + (b.classList.contains('pri') ? '*' : '')),
          whole: all.every(({ b, r }, i) => b.scrollWidth <= b.clientWidth + 1 && r.left >= box.left && r.right <= box.right + 0.5 && Math.abs(r.top - all[0].r.top) < 1 && (!i || r.left >= all[i - 1].r.right)),
          plain: getComputedStyle(f.querySelector('a')).textDecorationLine,
        };
      })()`);
      const words = (link) => [...(d.phone ? ["Open thread"] : []), "Dismiss", link];
      assert.deepEqual(await buttons(), { words: words("Open in Link*"), whole: true, plain: "none" });
      assert.equal(await app.run(`document.querySelectorAll('.akn-focus .rbk-link, .mbi-sheet .rbk-link').length`), 0, "its link is said once");
      // Down to the narrowest phone each button holds its mark and words clear of its round ends, the row going to two if it must.
      if (d.phone) {
        for (const width of [360, 320, d.width]) {
          await app.send("Emulation.setDeviceMetricsOverride", { width, height: d.height, deviceScaleFactor: 0, mobile: true });
          await app.until(`innerWidth === ${width} && ${foot}.getBoundingClientRect().width === ${width}`, 5_000);
          const tight = await app.run(`(() => {
            const box = ${foot}.getBoundingClientRect();
            return [...${foot}.querySelectorAll('.u-btn')].map((b) => {
              const r = b.getBoundingClientRect(), words = document.createRange();
              words.selectNodeContents(b);
              const w = words.getBoundingClientRect();
              return { says: b.textContent.trim(), start: Math.round(w.left - r.left), end: Math.round(r.right - w.right), inside: r.left >= box.left + 16 && r.right <= box.right - 15.5 };
            }).filter((b) => b.start < 11 || b.end < 11 || !b.inside);
          })()`);
          assert.deepEqual(tight, [], `at ${width}px`);
        }
      }

      // A reply written: Send is the one filled, and both step back; emptied, Link leads again.
      await app.run(`(${line}.focus(), true)`);
      await app.send("Input.insertText", { text: "Ask for a refund." });
      await app.until(`!!${foot}.querySelector('.nc-go')`, 5_000);
      assert.deepEqual(await buttons(), { words: words("Open in Link"), whole: true, plain: "none" });
      await app.run(`(${line}.select(), true)`);
      await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 });
      await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 });
      await app.until(`!${foot}.querySelector('.nc-go')`, 5_000);
      assert.deepEqual((await buttons()).words, words("Open in Link*"));
    } finally {
      await app.close();
    }
  });
}
