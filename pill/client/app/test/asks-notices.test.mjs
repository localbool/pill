// Asks and notices, surface 10 (waves/active #62886): what the new layout does, against a real hub. That each answer given
// where the layout now puts it is the answer the hub keeps: from a card's summary, a comment opened under one question of
// several, a pinned file's verdict and a refund's from the page's foot, and a notice's reply line. That nothing a yes would
// do is hidden: a card says a spend's amount, and draws whole what is not a plain question. And that a notice expands and
// comes back. The looks are asks-notices-shots.mjs's.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { HOVER_FLAGS, openApp } from "./browser.mjs";
import { HUB, rows } from "./deliverables-seed.mjs";
import { pictures, seedWorld } from "./asks-notices-world.mjs";

const live = !!process.env.CHROME && existsSync(HUB);
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("asks and notices: what is answered in the new layout is what the hub keeps", { skip: !live && "needs CHROME and a built pill-hub", timeout: 420_000 }, async (t) => {
  process.env.PILL_HUB_BIN = HUB;
  const had = process.env.PILL_DEMO_HUB_ENV;
  process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "redpill" });
  const app = await openApp({ width: 1440, height: 900, quiet: true, chrome: HOVER_FLAGS, room: 64, signal: t.signal });
  try {
    await app.listen();
    const w = seedWorld(app.hub, pictures());
    assert.deepEqual(w.log, [], "the world is whole");
    const ask = (id) => rows(app.hub, "ask").find((a) => a.id === id);
    const kept = async (what, get) => {
      for (let i = 0; i < 100; i++) {
        const v = get();
        if (v) return v;
        await sleep(150);
      }
      assert.fail(`not kept: ${what}`);
    };
    const view = (id) => `document.querySelector(${J(`.main.akv:is([data-ask="${id}"],[data-notice="${id}"])`)})`;
    const card = (title) => `[...document.querySelectorAll('.th article.ask')].find((c) => c.getAttribute('aria-label') === ${J(title)})`;
    const go = (screen) => app.run(`(__pill.go(${J({ project: w.project, screen })}), true)`);
    /** Pressed as a mouse does, where it is drawn: a button under something else is not pressed. */
    const press = async (el) => {
      await app.until(`!!${el} && !${el}.disabled`, 15_000);
      await app.run(`(${el}.scrollIntoView({ block: 'center' }), true)`);
      await sleep(400);
      const p = await app.run(`(() => { const r = ${el}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: p.x, y: p.y, button: "left", clickCount: 1 });
      await sleep(200);
    };
    const button = (scope, words) => `[...(${scope}?.querySelectorAll('button') ?? [])].find((b) => b.getClientRects().length && new RegExp(${J(words)}).test(b.textContent.trim()))`;
    const type = (text) => app.send("Input.insertText", { text });

    await t.test("a card says a spend's amount, and draws whole what a yes would do", async () => {
      await go({ kind: "thread", id: w.spend.thread });
      await app.until(`!!${card(w.spend.title)}`, 20_000);
      assert.match(await app.run(`${card(w.spend.title)}.textContent`), /€1,840\.00/);
      await go({ kind: "thread", id: w.approve.thread });
      await app.until(`!!${card(w.approve.title)}`, 20_000);
      assert.match(await app.run(`${card(w.approve.title)}.textContent`), /Replaces the receipt every customer gets/);
      await app.until(`${card(w.approve.title)}.querySelector('.afl-f')?.textContent.trim() === 'Receipt email.png'`, 15_000);
    });

    await t.test("a card's summary sends the answers it shows, and the thread keeps a receipt", async () => {
      await go({ kind: "thread", id: w.two.thread });
      await app.until(`!!${card(w.two.title)}`, 20_000);
      assert.deepEqual(await app.run(`[...${card(w.two.title)}.querySelectorAll('.agl-a')].map((e) => e.textContent)`), ["Ten days", "Free over €50"]);
      await press(button(card(w.two.title), "^Send 2 recommended$"));
      const a = await kept("both answers", () => ((r) => (r?.state === "answered" ? r : null))(ask(w.two.id)));
      assert.deepEqual(a.parts.map((p) => p.answer.value.options), [["ten"], ["free"]]);
      await app.until(`[...document.querySelectorAll('.th .arc')].some((r) => /Ten days/.test(r.textContent) && /Free over €50/.test(r.textContent))`, 20_000);
    });

    await t.test("a comment opened under one of several questions goes with its answer; the button says whose answers they are", async () => {
      await go({ kind: "needs", ask: w.big.id });
      await app.until(`!!${view(w.big.id)}?.querySelector('.akb .btn.pri')`, 20_000);
      const send = `${view(w.big.id)}.querySelector('.akb .btn.pri')`;
      assert.equal(await app.run(`${send}.textContent.trim()`), "Send 3 recommended");
      const first = `${view(w.big.id)}.querySelector('[data-part="roll"]')`;
      // Another option, then the recommended one again: now it is the member's own pick.
      await press(`${first}.querySelector('.aop-o input[value="all"]').closest('label')`);
      await app.until(`!${view(w.big.id)}.querySelector('[data-part="first"]')`, 5_000);
      await press(`${first}.querySelector('.aop-o input[value="stages"]').closest('label')`);
      await app.until(`${send}.textContent.trim() === 'Send 3 answers'`, 5_000);
      await press(button(first, "^Add a comment$"));
      await app.until(`document.activeElement?.tagName === 'TEXTAREA' && ${first}.contains(document.activeElement)`, 5_000);
      await type("Start with the EU at ten.");
      await press(send);
      const a = await kept("the answers", () => ((r) => (r?.state === "answered" ? r : null))(ask(w.big.id)));
      assert.equal(a.parts.find((p) => p.id === "roll").answer.note, "Start with the EU at ten.");
      assert.deepEqual(a.parts.find((p) => p.id === "first").answer.value.options, ["eu"], "the follow-up too");
    });

    await t.test("a refund is approved, and a pinned file sent back with words, from the page's foot", async () => {
      await go({ kind: "needs", ask: w.preflight.id });
      const foot = (id) => `${view(id)}?.querySelector('.akb.akb-slot')`;
      // Each fact on a wide page is a row; on a phone its value goes under its label, nearer to it than the fact before.
      const facts = () => app.run(`(() => {
        const at = (e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect(); };
        return [...(${view(w.preflight.id)}?.querySelectorAll('.nip-pf .nip-kv > div') ?? [])].map((r) => { const k = at(r.querySelector('dt')), v = at(r.querySelector('dd')); return { top: k.top, label: k.bottom, value: v.top, end: v.bottom }; });
      })()`);
      await app.until(`${view(w.preflight.id)}?.querySelectorAll('.nip-pf .nip-kv > div').length === 5`, 20_000);
      for (const f of await facts()) assert.ok(f.value < f.label, "a row on a wide page");
      await app.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 0, mobile: true });
      await app.until(`(() => { const r = ${view(w.preflight.id)}?.querySelector('.nip-pf .nip-kv > div'); return !!r && r.querySelector('dd').getBoundingClientRect().top >= r.querySelector('dt').getBoundingClientRect().bottom; })()`, 10_000);
      const stacked = await facts();
      stacked.slice(1).forEach((f, i) => assert.ok(f.value - f.label < f.top - stacked[i].end, `a label by its own value: ${J([f, stacked[i]])}`));
      await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 0, mobile: false });
      await app.until(`innerWidth === 1440`, 5_000);
      await press(button(foot(w.preflight.id), "^Approve$"));
      await kept("the yes", () => ask(w.preflight.id)?.parts[0].answer?.value.kind === "yes");
      await go({ kind: "needs", ask: w.approve.id });
      await press(button(foot(w.approve.id), "^Request changes$"));
      await app.until(`document.activeElement?.tagName === 'TEXTAREA' && ${foot(w.approve.id)}.contains(document.activeElement)`, 5_000);
      await type("Keep the old subject line.");
      await sleep(900);
      await press(button(foot(w.approve.id), "^(Request changes|Decline)$"));
      const no = await kept("the no", () => ask(w.approve.id)?.parts[0].answer);
      assert.equal(no.value.kind, "no");
      assert.equal(no.note, "Keep the old subject line.");
    });

    await t.test("a notice shows one file at a time, expands and comes back, and its reply reaches its thread", async () => {
      await go({ kind: "needs" });
      const face = `document.querySelector('.main.akn li[data-notice-id="${w.rich.id}"] > .akno-face')`;
      await app.until(`!!${face}`, 20_000);
      await app.run(`(${face}.click(), true)`);
      await app.until(`${view(w.rich.id)}?.querySelectorAll('.aft-t').length === 3`, 20_000);
      const seen = `[...${view(w.rich.id)}.querySelectorAll('.akp-slot')].filter((s) => getComputedStyle(s).visibility !== 'hidden').map((s) => s.getAttribute('aria-label'))`;
      assert.deepEqual(await app.run(seen), ["Checkout trial report.md"]);
      await press(`[...${view(w.rich.id)}.querySelectorAll('.aft-t')][2]`);
      await app.until(`JSON.stringify(${seen}) === ${J(J(["Checkout, phone.png"]))}`, 5_000);
      await press(`${view(w.rich.id)}.querySelector('.akv-exp')`);
      await app.until(`${view(w.rich.id)}.hasAttribute('data-single-expand')`, 5_000);
      const side = await app.run(`(() => { const v = ${view(w.rich.id)}, a = v.querySelector('.akpin').getBoundingClientRect(), b = v.querySelector('.akn-words').getBoundingClientRect(); return a.right <= b.left; })()`);
      assert.ok(side, "its files beside its words");
      await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await app.until(`!!${view(w.rich.id)} && !${view(w.rich.id)}.hasAttribute('data-single-expand')`, 5_000);
      await press(`${view(w.rich.id)}.querySelector('.nc-lt')`);
      await type("Split the phone orders out next time.");
      await press(`${view(w.rich.id)}.querySelector('.nc-go')`);
      await app.until(`${view(w.rich.id)}.querySelector('.nc-lt').value === ''`, 5_000);
      await go({ kind: "thread", id: w.rich.thread });
      await app.until(`[...document.querySelectorAll('.th .me')].some((m) => /Split the phone orders out next time\\./.test(m.textContent))`, 30_000);
    });
    assert.deepEqual(app.said.filter((s) => s.level === "error" && !s.text.startsWith("[network]")).map((s) => s.text.slice(0, 200)), [], "nothing said in error");
  } finally {
    await app.close();
    if (had === undefined) delete process.env.PILL_DEMO_HUB_ENV;
    else process.env.PILL_DEMO_HUB_ENV = had;
  }
});
