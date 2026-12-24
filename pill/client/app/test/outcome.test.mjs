// An outcome's tasks a thread holds: grouped as In progress (never "Moving"), open from the start, each row
// naming the role its thread is in.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const text = (sel) => `[...document.querySelectorAll(${JSON.stringify(sel)})].map(e => e.textContent.trim())`;

test("an outcome shows its held tasks as In progress, with the role each is in", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    const native = rows(app.hub, "outcome").find((o) => o.title === "Companion app v1" && !o.parent);
    const caller = rows(app.hub, "thread").find((t) => t.title === "Client address in the dashboard");
    assert.ok(native && caller, "the lean seed's outcome and discussion");
    const filed = cmd(app.hub, "item.file", { project: native.project, outcome: native.id, title: "Trace the caller header", closes_on: { kind: "manual" } });
    const item = filed.result.output.item;
    assert.ok(cmd(app.hub, "item.claim", { item, thread: caller.id, lease: 3_600_000 }).ok, "claimed by the discussion");
    await app.run(`__pill.go({ project: ${JSON.stringify(native.project)}, screen: { kind: "outcome", id: ${JSON.stringify(native.id)} } })`);
    await app.until(`document.querySelector('.main h1')?.textContent === 'Companion app v1'`);
    // The group, open without a click, and the count beside the title.
    const head = await app.until(`(${text(".main .gp .fw .one")}).find((t) => t.startsWith('In progress'))`);
    assert.equal(head, "In progress");
    assert.equal(await app.run(`[...document.querySelectorAll('.main .gp .fw')].find((b) => b.textContent.includes('In progress')).getAttribute('aria-expanded')`), "true");
    // The lane strip (Direction A): its In progress cell counts the task a thread holds.
    assert.ok((await app.run(`[...document.querySelectorAll('.main .cnt.oc-strip li')].map((l) => l.querySelector('.oc-k').textContent + ' ' + l.querySelector('.oc-v > b').textContent)`)).includes("In progress 1"), "the strip counts it In progress");
    // The row names the role its thread is in: a discussion is Hive's.
    const second = await app.until(`[...document.querySelectorAll('.main .ar')].find((r) => r.querySelector('.l1')?.textContent === 'Trace the caller header')?.querySelector('.l2')?.textContent`);
    assert.equal(second, "Hive");
    // Opened, the task says In progress too.
    await app.run(`[...document.querySelectorAll('.main .ar')].find((r) => r.textContent.includes('Trace the caller header')).click()`);
    await app.until(`document.querySelector('.main .itm .itt')?.textContent === 'Trace the caller header'`);
    assert.equal(await app.run(`document.querySelector('.itm .stl .st').textContent`), "In progress");
    assert.doesNotMatch(await app.run(`document.querySelector('.main').textContent`), /Moving/);
  } finally {
    await app.close();
  }
});

// "Move to Later" parks an outcome until it is resumed: the hub takes it (no time to wake at is sent), the menu then
// offers Resume, and Resume brings it back.
test("Move to Later parks an outcome until it is resumed, and Resume brings it back", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    const outcome = rows(app.hub, "outcome").find((o) => o.title === "Companion app v1" && !o.parent);
    assert.ok(outcome && outcome.state === "open", "the lean seed's open outcome");
    const state = () => rows(app.hub, "outcome").find((o) => o.id === outcome.id);
    const pick = (words) => `(async () => {
      document.querySelector('.main .mh .omb').click();
      const end = Date.now() + 5000;
      for (;;) {
        const mi = [...document.querySelectorAll('[data-slot=menu-content] .mi')].find((m) => m.textContent.trim() === ${JSON.stringify(words)});
        if (mi) { mi.click(); return true; }
        if (Date.now() > end) return [...document.querySelectorAll('[data-slot=menu-content] .mi')].map((m) => m.textContent.trim());
        await new Promise((r) => setTimeout(r, 50));
      }
    })()`;
    await app.run(`__pill.go({ project: ${JSON.stringify(outcome.project)}, screen: { kind: "outcome", id: ${JSON.stringify(outcome.id)} } })`);
    await app.until(`document.querySelector('.main .mh h1')?.textContent === 'Companion app v1'`, 15_000);

    assert.equal(await app.run(pick("Move to Later")), true);
    const end = Date.now() + 10_000;
    while (state().state !== "later" && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    const parked = state();
    assert.equal(parked.state, "later", `the hub took the park: ${JSON.stringify(parked)}`);
    assert.ok(parked.wake == null, "parked until resumed: no time to wake at");

    assert.equal(await app.run(pick("Resume")), true, "a parked outcome's menu offers Resume");
    const back = Date.now() + 10_000;
    while (state().state !== "open" && Date.now() < back) await new Promise((r) => setTimeout(r, 100));
    assert.equal(state().state, "open", "Resume brings it back");
    assert.ok(state().wake == null);
  } finally {
    await app.close();
  }
});
