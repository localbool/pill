// Banked resets on a harness's page against a real hub: Claude Code's one
// sign-in (Claude Max) has no Usage while nothing is banked; with four, each
// is a row under Usage, the one to spend now first, with why now; Use now
// spends in one press; Spend when best is a switch; one below its threshold
// can't be spent, and nothing offers to put one account before another; one
// cooling down says so. At 1440 and at 390, with no mid-dots or dashes, and
// nothing outside the page.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { FOUR, LAYER } from "./resets.mjs";

const ACCOUNT = "Claude Max";
// Settings is a place (UNIFIED_SPEC 7.12): a harness's page is Models' `#/settings/models/<harness>`, under its bar.
const usage = `document.querySelector('.us-page .hx-page .hx-use')`;
const rowsOf = `[...document.querySelectorAll('.us-page .hx-use .bnk-r')]`;
const row = (scope) => `${rowsOf}.find((r) => r.querySelector('.bnk-h > .rsb:first-child')?.textContent === ${JSON.stringify(scope)})`;
const button = (within, words) => `[...${within}.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(words)})`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Claude Code's page, from its row on Models. A sign-in link opens the account's own page now
 * (`#/settings/models/provider/<account>`, UNIFIED_SPEC 7.12), which has no Account and API Provider to switch between,
 * so the harness's page is reached from Models as a member reaches it.
 */
async function openClaudeCode(app, phone) {
  await app.run(LAYER);
  await app.run(`(location.hash = '#/settings/models', true)`);
  const cc = `[...document.querySelectorAll('.us-page ul[aria-label=Harnesses] li[data-harness] .u-row')].find((b) => b.querySelector('.u-row-n')?.textContent === 'Claude Code')`;
  await app.until(`!!${cc}`, 15_000);
  await app.run(`${cc}.click()`);
  await app.until(`document.querySelector('.us-page #us-t')?.textContent.trim() === 'Claude Code' && !!document.querySelector('.us-page .hx-page')`, 15_000);
  if (phone) await sleep(250);
}

for (const [width, height] of [[1440, 900], [390, 844]]) {
  test(`banked resets on a harness's page: none, then each reset with why now, one press to spend, the threshold and cooldown, at ${width}px`, async (t) => {
    const app = await openApp({ width, height, signal: t.signal });
    try {
      if (width <= 600) await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: true });
      await openClaudeCode(app, width <= 600);
      // None banked and no windows: no Usage at all, not an empty one.
      assert.equal(await app.run(`!!${usage}`), false, "Usage with nothing in it");

      await app.run(FOUR(ACCOUNT));
      await app.until(`!!${usage}`);
      assert.equal(await app.run(`${usage}.querySelector('h2').textContent`), "Usage");
      // The one to spend now first, then the first to lapse.
      assert.deepEqual(await app.run(`${rowsOf}.map((r) => r.querySelector('.bnk-h > .rsb:first-child').textContent)`), ["All models", "Gemini", "Fable only", "Claude & GPT"]);
      // Why now: what it gives back and the week's own reset, in words.
      const why = await app.run(`[...${row("All models")}.querySelectorAll('.bnk-w span')].map((s) => s.textContent)`);
      assert.deepEqual(why.slice(0, 3), ["Now", "+78% for about 12 h", "Natural reset 2 d later"]);
      assert.equal(await app.run(`${row("All models")}.querySelector('.bnk-h .q').textContent`), "2 left");

      // Use now spends at once: one press, no second step.
      await app.run(`${button(row("All models"), "Use now")}.click()`);
      await app.until(`window.__sent.length === 1`);
      assert.deepEqual(await app.run(`window.__sent[0]`), { name: "account.spend_reset", args: { account: ACCOUNT, reset_id: "now" } });
      // Spend when best: a switch, by the reset's id.
      await app.run(`${row("All models")}.querySelector('[role="switch"]').click()`);
      await app.until(`window.__sent.length === 2`);
      assert.deepEqual(await app.run(`window.__sent[1]`), { name: "account.spend_when_best", args: { account: ACCOUNT, reset_id: "now", on: true } });
      assert.equal(await app.run(`${row("All models")}.querySelector('.tgl .q').textContent`), "Spend when best");

      // Below its threshold: Use now can't be pressed, and says why; nothing puts this account before another.
      const lapsing = row("Gemini");
      assert.equal(await app.run(`${button(lapsing, "Use now")}.disabled`), true);
      assert.deepEqual(await app.run(`[...${lapsing}.querySelectorAll('.bnk-a .rsb')].map((s) => s.textContent)`), ["Below claim threshold"]);
      assert.equal(await app.run(`${lapsing}.querySelector('.bnk-h .rsb.hot')?.textContent`), "Expires in 16 h", "a close expiry stands out");
      assert.equal(await app.run(`${row("Fable only")}.querySelector('.bnk-h .rsb.hot')`), null, "a week out is not close");
      const page = await app.run(`document.querySelector('.us-page .hx-page').textContent`);
      assert.doesNotMatch(page, /Prioritiz|Quota-aware|Expiry-aware|Covered|pool|API fallback/i);
      assert.ok(!/[·—–]/.test(page), "a mid-dot or a dash on the page");

      // Cooling down: no Use now, the time it has left.
      const cool = row("Claude & GPT");
      assert.equal(await app.run(`!!${button(cool, "Use now")}`), false);
      assert.equal(await app.run(`${cool}.querySelector('.bnk-a .rsb').textContent`), "Cooldown 2 h");

      // Nothing outside Usage, and (on a phone) every button a finger's size.
      const out = await app.run(`(() => {
        const s = ${usage}.getBoundingClientRect();
        return [...${usage}.querySelectorAll('button, [role="switch"], .rsb, .bnk-w span')].filter((e) => {
          const r = e.getBoundingClientRect();
          return r.width && (r.left < s.left - 0.5 || r.right > s.right + 0.5);
        }).map((e) => e.textContent.trim() || e.getAttribute('aria-label'));
      })()`);
      if (out.length) {
        // Where they stand, for the report: Usage's box, the page's column and the first few that fall outside.
        const where = await app.run(`(() => {
          const box = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right), Math.round(r.width)]; };
          return { vw: innerWidth, usage: box(${usage}), col: box(document.querySelector('.us-page .u-set-col')), body: box(document.querySelector('.us-page .u-body')), first: [...${usage}.querySelectorAll('button, .rsb')].slice(0, 4).map((e) => [e.textContent.trim().slice(0, 20), box(e)]) };
        })()`);
        assert.fail(`outside Usage: ${JSON.stringify(out)} ${JSON.stringify(where)}`);
      }
      if (width <= 600) {
        const small = await app.run(`[...${usage}.querySelectorAll('button:not([disabled]):not([role=switch])')].map((b) => [b.textContent.trim(), Math.round(b.getBoundingClientRect().height)]).filter(([, h]) => h < 44)`);
        assert.deepEqual(small, [], "a button under 44px on a phone");
      }

      // On an API provider, the account's resets are not shown: they are the account's.
      await app.run(`[...document.querySelectorAll('.us-page .hx-seg [data-slot=segmented-control-item]')].find((b) => b.textContent.trim() === 'API Provider').click()`);
      await app.until(`!${usage}`);
      await app.run(`[...document.querySelectorAll('.us-page .hx-seg [data-slot=segmented-control-item]')].find((b) => b.textContent.trim() === 'Account').click()`);

      // Spent and lapsed: none left, and Usage is gone again.
      await app.run(`window.__setResets(${JSON.stringify(ACCOUNT)}, [{ id: "now", clears: "seven_day", scope: "all", left: 0, usable: true }, { id: "old", clears: "seven_day", scope: "all", left: 1, usable: true, expires_at: Date.now() - 3600000 }])`);
      await app.until(`!${usage}`);
    } finally {
      await app.close();
    }
  });
}
