// The Findings stock View (`cybersecurity.findings`) run for real (Review 1 P1-4, inv 8): its own bundle in a vm over a
// stand-in DOM (stock-view-harness.mjs), against a strict stub `pill` that answers as the bridge does. Held here: the
// sample says it is one; a source's rows page to a bound and say Partial past it; once live the page store and the
// sample never speak for the source (states, splits, history, people, links); throttled and unavailable reads retry on a
// bounded backoff; a triage answered unknown_outcome / conflict / denied says so truthfully; every sample finding's
// brief fits pill.discuss and carries no hidden text.

import { test } from "node:test";
import assert from "node:assert/strict";
import { runBundle, settle, HEvent } from "./stock-view-harness.mjs";
import { findingsHtml, FINDINGS } from "./findings-view.mjs";

const HTML = findingsHtml();
const DISCUSS_MOST = { title: 120, subject: 120, kind: 40, facts: 12, fact: 160, instruction: 1000, prompt: 200 };
const LIST_MOST = 100;

/** A source's finding as `security.findings@1` lists it. */
const item = (n, more = {}) => ({ id: `f${n}`, rev: `r${n}`, title: `Finding ${n}`, severity: n % 2 ? "high" : "critical", state: "new", evidence_ref: null, ...more });

/**
 * A strict stub `pill`: `list` refuses a limit past 100 and pages `rows` 100 at a time (`next`); `answers` (a queue)
 * overrides the next list answers; writes answer `write`. Everything asked is kept in `asked`.
 */
function stub({ rows = [], answers = [], write = { ok: true, rev: "r2" }, stored = null, storeLate = 0, links = [] } = {}) {
  const asked = { list: [], writes: [], toasts: [], discuss: [], stores: [], calls: [], menus: [], subs: [] };
  const queue = [...answers];
  // A late store answers only when the test lets it (after the source has), the race Review 1 named.
  let release = () => {};
  const gate = storeLate ? new Promise((r) => (release = r)) : Promise.resolve();
  asked.release = () => release();
  const pill = {
    ready() {},
    toast: (m) => (asked.toasts.push(m), null),
    menu: async (items) => (asked.menus.push(items), asked.menuPick ?? null),
    confirm: async () => true,
    select: async (o) => (asked.select = o, null),
    open: async () => null,
    discuss: (b) => (asked.discuss.push(b), null),
    clipboard: { write: async () => true },
    export: { csv: async () => null },
    call: async (tool, args) => (asked.calls.push([tool, args]), { tool, read: true, answer: { rows: links, next_cursor: null } }),
    data: { list: async () => [] },
    store: {
      get: () => gate.then(() => (stored ? { value: stored } : null)),
      set: async (k, v) => (asked.stores.push(v), null),
    },
    contract: {
      subscribe: (slot, cb) => (asked.subs.push(cb), () => {}),
      call: async (slot, op, input, opts) => {
        if (op === "list") {
          asked.list.push(input);
          if (input.limit > LIST_MOST) return { ok: false, code: "invalid" };
          if (queue.length) return queue.shift();
          const from = input.cursor ? Number(input.cursor) : 0;
          const page = rows.slice(from, from + input.limit);
          const next = from + input.limit < rows.length ? String(from + input.limit) : null;
          return { ok: true, data: { items: page, next }, rev: "g1" };
        }
        asked.writes.push({ op, input, opts });
        return typeof write === "function" ? write() : write;
      },
    },
  };
  return { pill, asked };
}

const rowsShown = (v) => v.doc.querySelectorAll(".fx-row").length;
const srcText = (v) => v.doc.getElementById("fx-src-w").textContent;

test("sample: says Sample, shows its 13 clusters, offers Assign; no source read past 100 a page", async () => {
  const { pill, asked } = stub();
  const v = await runBundle(HTML, pill);
  assert.equal(rowsShown(v), FINDINGS.length);
  assert.match(srcText(v), /^Sample/, "made-up data says so");
  assert.ok([...v.doc.querySelectorAll(".u-insp-acts .u-btn")].some((b) => b.textContent === "Assign"));
  assert.ok(asked.list.every((i) => i.limit <= LIST_MOST));
});

test("live: a source's rows replace the sample, page by page to 10 pages, and say Partial past them", async () => {
  // 250 rows: three pages, all shown, not partial.
  {
    const { pill, asked } = stub({ rows: Array.from({ length: 250 }, (_, i) => item(i)) });
    const v = await runBundle(HTML, pill);
    assert.deepEqual(asked.list.map((i) => i.cursor ?? null), [null, "100", "200"]);
    assert.ok(asked.list.every((i) => i.limit <= LIST_MOST));
    assert.equal(rowsShown(v), 250);
    assert.doesNotMatch(srcText(v), /Sample|Partial/);
    assert.match(srcText(v), /250 findings/);
  }
  // 1,050 rows: ten pages read, the rest not, and it says Partial.
  {
    const { pill, asked } = stub({ rows: Array.from({ length: 1050 }, (_, i) => item(i)) });
    const v = await runBundle(HTML, pill);
    assert.equal(asked.list.length, 10);
    assert.equal(rowsShown(v), 1000);
    assert.match(srcText(v), /^Partial/);
  }
});

test("live purity: the page store never sets a source's states or adds rows; no sample history, people or links", async () => {
  const stored = { owners: { f1: "M. Chen" }, states: { f1: "Refuted", f2: "Mitigated" }, extra: [{ id: "FND-099", title: "Made up", state: "Open", sev: "High", impact: "High", sources: 1 }], log: Object.fromEntries(["f1", "f2", "f3"].map((id) => [id, [{ id: "s1", at: "2026-12-20T10:00:00Z", title: "Sample triage", detail: "" }]])) };
  // The store answers after the source does (the race Review 1 named), and once before it.
  for (const storeLate of [true, false]) {
    const { pill, asked } = stub({ rows: [item(1), item(2), item(3, { state: "accepted" })], stored, storeLate, links: [{ id: "thr_1", title: "Gateway release triage" }] });
    const v = await runBundle(HTML, pill);
    assert.equal(rowsShown(v), 3, "live before the store answers");
    asked.release();
    await settle();
    const ids = [...v.doc.querySelectorAll(".fx-row")].map((r) => r.getAttribute("data-id"));
    assert.deepEqual(ids.sort(), ["f1", "f2", "f3"], "no split row from the sample's store");
    assert.equal(v.doc.querySelector('.fx-row[data-id="f1"]').getAttribute("data-state"), "Open", "the source's state, not the store's");
    assert.equal(v.doc.querySelector('.fx-row[data-id="f3"]').getAttribute("data-state"), "Accepted", "accepted is its own state");
    // Its inspector: no Assign (the sample's people), no sample history, no sample links.
    const acts = [...v.doc.querySelectorAll(".u-insp-acts .u-btn")].map((b) => b.textContent);
    assert.ok(!acts.includes("Assign"), JSON.stringify(acts));
    assert.equal(v.doc.querySelectorAll(".u-insp-link").length, 0);
    const events = v.ui.timelines.at(-1).events;
    assert.ok(!events.some((e) => /Imported from|Sample triage/.test(e.title)), JSON.stringify(events));
    // No unknown-impact KPI inflated by rows that say nothing of impact.
    assert.match(v.doc.getElementById("fx-kpis").textContent, /0Unknown impact/);
    // A live save keeps owners and history only.
    v.doc.dispatchEvent(new HEvent("keydown", { key: "j" }));
    asked.menuPick = "Mitigated";
    v.doc.querySelector(".u-insp-acts").children.find((b) => /State/.test(b.textContent)).click();
    await settle();
    for (const s of asked.stores) {
      assert.deepEqual(Object.keys(s).sort(), ["live_log", "log"], "live, only the member's own history, apart from the sample's");
      assert.deepEqual(s.log, stored.log, "the sample's history is kept as it was, never written to");
    }
  }
});

test("retries: unavailable and rate_limited wait 1s, 2s, 4s… (or as told), five times at most, then live", async () => {
  {
    const { pill, asked } = stub({ rows: [item(1)], answers: [{ ok: false, code: "unavailable" }, { ok: false, code: "unavailable" }, { ok: false, code: "rate_limited", retryAfterMs: 5000 }] });
    const v = await runBundle(HTML, pill);
    assert.equal(asked.list.length, 1);
    await v.clock.advance(999);
    assert.equal(asked.list.length, 1, "not before 1s");
    await v.clock.advance(1);
    assert.equal(asked.list.length, 2);
    await v.clock.advance(2000);
    assert.equal(asked.list.length, 3);
    await v.clock.advance(4999);
    assert.equal(asked.list.length, 3, "as long as it was told (5s), past the 4s step");
    await v.clock.advance(1);
    assert.equal(asked.list.length, 4);
    assert.equal(rowsShown(v), 1, "live");
  }
  {
    const down = Array.from({ length: 20 }, () => ({ ok: false, code: "unavailable" }));
    const { pill, asked } = stub({ answers: down });
    const v = await runBundle(HTML, pill);
    await v.clock.advance(120_000);
    assert.equal(asked.list.length, 6, "the first read and five retries, no more");
    assert.equal(v.clock.pending.length, 0, "no timer left");
    assert.match(srcText(v), /^Sample/, "never live on nothing");
  }
});

test("a triage says what happened: ok changes it; unknown_outcome may have saved and reloads; conflict reloads; denied is said", async () => {
  const cases = [
    [{ ok: true, rev: "r9" }, /f1 · Mitigated/, 1],
    [{ ok: false, code: "unknown_outcome" }, /^May have saved · reloading$/, 2],
    [{ ok: false, code: "conflict" }, /changed at its source · reloading/, 2],
    [{ ok: false, code: "denied" }, /was not changed at its source/, 1],
  ];
  for (const [answer, said, lists] of cases) {
    const { pill, asked } = stub({ rows: [item(1)], write: answer });
    const v = await runBundle(HTML, pill);
    asked.menuPick = "Mitigated";
    v.doc.querySelector(".u-insp-acts").children.find((b) => /State/.test(b.textContent)).click();
    await settle();
    assert.equal(asked.writes.length, 1);
    const w = JSON.parse(JSON.stringify(asked.writes[0]));
    assert.deepEqual(w.input, { id: "f1", state: "resolved" }, "the row named in the input");
    assert.equal(w.opts.expectedRev, "r1");
    assert.match(w.opts.key, /^w[0-9a-f]{24}$/, "a fresh idempotency key, never the row id");
    assert.ok(asked.toasts.some((t) => said.test(t)), `${JSON.stringify(answer)}: ${JSON.stringify(asked.toasts)}`);
    assert.equal(asked.list.length, lists, `${JSON.stringify(answer)} lists again: ${lists > 1}`);
    if (!answer.ok) assert.equal(v.doc.querySelector('.fx-row[data-id="f1"]').getAttribute("data-state"), "Open", "never shown as done");
  }
});

test("every sample finding's brief fits pill.discuss (DISCUSS_MOST) and carries nothing the member does not see", async () => {
  const { pill, asked } = stub();
  const v = await runBundle(HTML, pill);
  for (const f of FINDINGS) {
    v.doc.querySelector(`.fx-row[data-id="${f.id}"]`).click();
    v.doc.dispatchEvent(new HEvent("keydown", { key: "d" }));
  }
  assert.equal(asked.discuss.length, FINDINGS.length);
  for (const b of asked.discuss) {
    assert.deepEqual(Object.keys(b).filter((k) => !["title", "subject", "kind", "facts", "instruction", "prompt"].includes(k)), [], "no hidden context");
    assert.ok(b.title.length >= 1 && b.title.length <= DISCUSS_MOST.title);
    assert.ok(b.subject.length <= DISCUSS_MOST.subject && b.kind.length <= DISCUSS_MOST.kind);
    assert.ok(b.facts.length >= 1 && b.facts.length <= DISCUSS_MOST.facts);
    for (const [k, val] of b.facts) assert.ok(k.trim() && val.trim() && k.length <= DISCUSS_MOST.fact && val.length <= DISCUSS_MOST.fact, JSON.stringify([k, val]));
    assert.ok(b.instruction.length <= DISCUSS_MOST.instruction && b.prompt.length <= DISCUSS_MOST.prompt);
  }
});

test("a filter that hides the selected finding moves the selection, and the inspector follows it", async () => {
  const { pill } = stub();
  const v = await runBundle(HTML, pill);
  const title = () => v.doc.querySelector(".u-insp-title").textContent;
  const selected = () => v.doc.querySelector('.fx-row[aria-selected="true"]');
  const first = title();
  assert.ok(v.doc.querySelector(".u-insp-meta").textContent.includes(selected().getAttribute("data-id")));
  const bar = v.ui.filterBars[0];
  // Refuted hides the selected (Disputed) finding.
  bar.opts.onChange({ query: "", tab: "refuted" });
  await settle();
  const now = selected();
  assert.ok(now, "a row is selected");
  assert.notEqual(title(), first, "the inspector moved off the hidden finding");
  assert.ok(v.doc.querySelector(".u-insp-meta").textContent.includes(now.getAttribute("data-id")), "the inspector shows the selected row");
});

test("a filter that matches nothing leaves no finding in the inspector; clearing it selects again", async () => {
  const { pill } = stub();
  const v = await runBundle(HTML, pill);
  assert.ok(v.doc.querySelector(".u-insp-title"), "a finding is shown first");
  const bar = v.ui.filterBars[0];
  bar.opts.onChange({ query: "no such finding anywhere", tab: "all" });
  await settle();
  assert.equal(v.doc.querySelectorAll(".fx-row").length, 0);
  assert.equal(v.doc.querySelector(".u-insp-title"), null, "no stale finding on screen");
  assert.match(v.doc.getElementById("fx-insp")?.textContent ?? v.text(), /Pick a finding/);
  bar.opts.onChange({ query: "", tab: "all" });
  await settle();
  const sel = v.doc.querySelector('.fx-row[aria-selected="true"]');
  assert.ok(sel && v.doc.querySelector(".u-insp-meta").textContent.includes(sel.getAttribute("data-id")));
});

test("a KPI is a tab: the inspector follows the selection it moves, and the bar shows its tab", async () => {
  const { pill } = stub();
  const v = await runBundle(HTML, pill);
  const kpi = (label) => v.doc.getElementById("fx-kpis").children.find((b) => b.textContent.endsWith(label));
  const selected = () => v.doc.querySelector('.fx-row[aria-selected="true"]');
  const shows = () => v.doc.querySelector(".u-insp-meta")?.textContent ?? "";
  const first = selected().getAttribute("data-id");
  // Unknown impact holds one finding, not the selected (Disputed) one: the selection moves and the inspector with it.
  kpi("Unknown impact").click();
  await settle();
  const now = selected();
  assert.ok(now && now.getAttribute("data-id") !== first, "the selection moved");
  assert.ok(shows().includes(now.getAttribute("data-id")), "the inspector shows the selected row");
  assert.equal(v.ui.filterBars[0].opts.active, "unknown", "the bar's tab follows the KPI");
});

test("a KPI with nothing in it leaves no finding in the inspector; a sample save keeps the live history", async () => {
  const live_log = { f9: [{ id: "l1", at: "2026-12-20T10:00:00Z", title: "Live triage", detail: "" }] };
  const { pill, asked } = stub({ stored: { log: {}, live_log } });
  const v = await runBundle(HTML, pill);
  await settle();
  // Nothing matches the search; a KPI then picks its tab over that nothing.
  v.ui.filterBars[0].opts.onChange({ query: "no such finding anywhere", tab: "all" });
  await settle();
  v.doc.getElementById("fx-kpis").children.find((b) => b.textContent.endsWith("Unknown impact")).click();
  await settle();
  assert.equal(v.doc.querySelector(".u-insp-title"), null, "no stale finding on screen");
  assert.match(v.doc.getElementById("fx-insp").textContent, /Pick a finding/);
  // Any sample save keeps the live history it did not write.
  v.ui.filterBars[0].opts.onChange({ query: "", tab: "all" });
  await settle();
  asked.menuPick = "Mitigated";
  v.doc.querySelector(".u-insp-acts").children.find((b) => /State/.test(b.textContent)).click();
  await settle();
  assert.ok(asked.stores.length > 0, "a save happened");
  for (const s of asked.stores) assert.deepEqual(s.live_log, live_log);
});
