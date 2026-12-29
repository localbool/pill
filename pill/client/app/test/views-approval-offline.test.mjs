// SEC-1: a yes to a View's script pressed offline is to the script and the schedule that were on screen. Published again
// before the device is back, the hub refuses it and says so, and the new one waits for a look of its own (`ApprovalBar`,
// `approveAction`). On the real app and a real hub, the page's line to it cut and mended by a proxy of the test's own.
// Live alone (CHROME and a built pill-hub).

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { openApp } from "./browser.mjs";
import { HUB, rows } from "./deliverables-seed.mjs";
import { createLatencyProxy } from "./latency-proxy.mjs";
import { seedApprovals } from "./views-seed.mjs";

const J = JSON.stringify;
const live = !!process.env.CHROME && existsSync(HUB);
const MINUTE = 60_000;
const APPROVE = "sidebar_page.action_approve";
const REFUSED = "This action changed since you were shown it: review it again, then approve it";
const ANEW = "Sync signups was just published. Review it again.";
const BUTTON = `[...document.querySelectorAll(".vw-approval .u-sheet-f button")].find((b) => b.textContent.trim() === "Approve")`;

test("a yes pressed offline is refused once what it was to has changed", { skip: !live && "needs CHROME and target/release/pill-hub", timeout: 300_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  t.after(() => app.close());
  const project = rows(app.hub, "project").find((p) => p.name === "Cobalt")?.id;
  const seeded = seedApprovals(app.hub, project);
  assert.deepEqual(seeded.said, []);
  const page = seeded.page.one;
  const proxy = await createLatencyProxy(app.port);
  t.after(() => proxy.close());
  await app.send("Page.navigate", { url: `http://127.0.0.1:${proxy.port}/` });
  await app.until(`location.port === ${J(String(proxy.port))} && typeof __pill !== 'undefined' && !!document.querySelector('.col') && __pill.the().status.caughtUp === true`, 60_000);

  /** The View as the hub keeps it: its one action, and every approval given. */
  const kept = () => {
    const v = rows(app.hub, "sidebar_page").find((x) => x.id === page);
    return { version: v.version, action: v.actions[0], approved: v.approved ?? [] };
  };
  const sent = () => proxy.commands.filter((c) => c.name === APPROVE);
  const said = (words) => app.until(`document.body.innerText.includes(${J(words)})`, 20_000);
  const press = () => app.run(`(${BUTTON}.click(), true)`);
  const ready = () => app.until(`!!${BUTTON} && ${BUTTON}.getAttribute("aria-disabled") !== "true"`, 10_000);

  /** Approve pressed offline on what is shown, `change` made to it meanwhile, then the line back: refused, and nothing approved. */
  const late = async (change) => {
    await app.run(`(__pill.go({ project: null, screen: { kind: "none" } }), true)`);
    await app.run(`(__pill.go({ project: ${J(project)}, screen: { kind: "view", slug: ${J(seeded.one)} } }), true)`);
    const shown = kept();
    await app.until(`__pill.the().row("sidebar_page", ${J(page)})?.version === ${shown.version} && !!document.querySelector(".vw-approve button")`, 20_000);
    await app.run(`(document.querySelector(".vw-approve button").click(), true)`);
    await ready();
    const before = sent().length;

    proxy.cut();
    await app.until(`__pill.the().status.caughtUp !== true || __pill.the().status.line !== "open"`, 20_000);
    await press();
    await app.until(`__pill.the().status.waiting === 1 && ${BUTTON}.getAttribute("aria-busy") === "true"`, 10_000);
    change();
    const now = kept();
    assert.equal(sent().length, before, "nothing reached the hub yet");
    assert.ok(now.version > shown.version, J(now));
    assert.deepEqual(now.approved, shown.approved);

    proxy.mend();
    await app.run(`(dispatchEvent(new Event("online")), true)`);
    await said(REFUSED);
    const yes = sent().slice(before);
    assert.deepEqual(yes.map((c) => c.args), [{ page, action: "sync-signups", expected_closure_sha256: shown.action.closure_sha256, expected_schedule_ms: shown.action.schedule_ms }], "a yes to what was shown, sent once");
    assert.deepEqual(kept(), now, "the one published since is not approved");

    // The new one has reached the page: the next press reads it again rather than approving it, and the one after is to it.
    await app.until(`__pill.the().row("sidebar_page", ${J(page)})?.version === ${now.version}`, 20_000);
    assert.equal(await app.run(`!!document.querySelector(".vw-approve")`), true, "it still waits");
    await ready();
    await press();
    await said(ANEW);
    assert.equal(sent().length, before + 1, "nothing more was sent");
    assert.deepEqual(kept().approved, shown.approved);
    await ready();
    await press();
    await app.until(`!document.querySelector(".vw-approval .u-facts") && !document.querySelector(".vw-approve")`, 20_000);
    assert.deepEqual(sent().at(-1).args, { page, action: "sync-signups", expected_closure_sha256: now.action.closure_sha256, expected_schedule_ms: now.action.schedule_ms });
    const last = kept().approved.filter((a) => a.closure_sha256 === now.action.closure_sha256 && a.approved_schedule_ms === now.action.schedule_ms);
    assert.equal(last.length, 1, J(kept().approved));
    // Both toasts gone, so the next one's words are its own.
    await app.until(`![${J(REFUSED)}, ${J(ANEW)}].some((w) => document.body.innerText.includes(w))`, 30_000);
    return { shown: shown.action, now: now.action };
  };

  await t.test("its script changed", async () => {
    const { shown, now } = await late(() => seeded.again());
    assert.notEqual(now.closure_sha256, shown.closure_sha256);
    assert.equal(now.schedule_ms, shown.schedule_ms);
  });

  await t.test("its schedule changed alone, which its closure leaves out", async () => {
    // Sooner than was approved, so it waits again; then sooner still, with the page offline.
    seeded.again("signups, again", 30 * MINUTE);
    const { shown, now } = await late(() => seeded.again("signups, again", 15 * MINUTE));
    assert.equal(now.closure_sha256, shown.closure_sha256);
    assert.deepEqual([shown.schedule_ms, now.schedule_ms], [30 * MINUTE, 15 * MINUTE]);
  });
});
