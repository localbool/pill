// A card of blocks, read by the app (`src/cards2/model.ts`) as the hub checks it (`crates/hub/src/cards/blocks.rs`): one
// set of cases, `crates/proto/src/card_blocks_cases.json`, holds both, so what the hub takes the app draws whole, and a
// change to either that the other does not know fails here or there. A case the hub refuses says what the app would have
// drawn of it (`draws`): a block left out, or one missing what was wrong.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { load } from "./ts.mjs";

const cases = JSON.parse(readFileSync(new URL("../../../crates/proto/src/card_blocks_cases.json", import.meta.url), "utf8"));
const dataOf = (c) => c.data ?? { blocks: c.blocks };

// The reader comes with the second design's renderer (wave V1): until it is here there is nothing to hold.
const skip = existsSync(new URL("../src/cards2/model.ts", import.meta.url)) ? false : "src/cards2/model.ts is not here yet (Cards v2, wave V1)";

/** What a block the hub took must still say once the app has read it: each of its rows, and every figure and word that
 *  tells one from another. */
const said = (v) => (v === null || v === undefined ? "" : String(v));
const WHOLE = {
  trend(b, r) {
    assert.equal(r.num.value, b.value);
    assert.equal(r.num.currency, said(b.currency));
    assert.equal(r.num.unit, said(b.unit));
    if (b.decimals != null) assert.equal(r.num.decimals, b.decimals);
    assert.equal(r.good, b.good ?? "none");
    assert.equal(r.kind, b.chart ?? "line");
    assert.equal(r.goal?.value ?? null, b.goal ?? null);
    if (b.goal_label) assert.equal(r.goal.label, b.goal_label);
    assert.equal(r.note, said(b.note));
    assert.equal(r.span, b.span ?? false);
    const given = b.ranges ? Object.entries(b.ranges) : [["", { points: b.points, prev: b.prev }]];
    assert.deepEqual(r.ranges.map((x) => x.name).sort(), given.map(([name]) => name).sort());
    for (const [name, range] of given) {
      const read = r.ranges.find((x) => x.name === name);
      const points = Array.isArray(range) ? range : (range.points ?? []);
      assert.deepEqual(read.pts, points.map((p, i) => (Array.isArray(p) ? p : [i, p])));
      if (range.prev != null) assert.equal(read.from, range.prev);
    }
    if (b.range) assert.equal(r.ranges[r.on].name, b.range);
  },
  metrics(b, r) {
    assert.deepEqual(r.items.map((m) => [m.label, m.num.value, m.num.currency, m.num.unit, m.delta, m.good, m.pts]), b.items.map((m) => [said(m.label), m.value, said(m.currency), said(m.unit), m.delta ?? null, m.good ?? "none", m.points ?? []]));
  },
  facts(b, r) {
    assert.deepEqual(r.items, b.items.map((f) => ({ label: said(f.label), value: said(f.value), note: said(f.note), tone: f.tone ?? "" })));
  },
  options(b, r) {
    assert.deepEqual(r.options.map((o) => [o.name, o.values, o.note]), b.options.map((o) => [o.name, Object.fromEntries(Object.entries(o.values).map(([k, v]) => [k, said(v)])), said(o.note)]));
    assert.deepEqual([...r.fields].sort(), [...(b.fields ?? new Set(b.options.flatMap((o) => Object.keys(o.values))))].sort());
    assert.equal(r.best !== null, b.best != null || b.best_by != null, "a pick named is a pick drawn");
    if (typeof b.best === "string") assert.equal(r.options[r.best].name, b.best);
    if (typeof b.best === "number") assert.equal(r.best, b.best);
    if (b.best_label) assert.equal(r.bestLabel, b.best_label);
  },
  parts(b, r) {
    assert.deepEqual(r.items.map((p) => [p.label, p.value]).sort(), b.items.map((p) => [said(p.label), p.value]).sort());
    assert.ok(Math.abs(r.items.reduce((sum, p) => sum + p.share, 0) - 100) < 1e-6, "the shares make a whole");
    // Of the total written beside them, too, but for what rounding the parts leaves (`TOTAL_OFF_MOST`).
    for (const p of r.items) assert.ok(Math.abs(p.share - (100 * p.value) / r.total.value) <= 1 + 1e-6, `${p.label} is drawn as its share of the total`);
    assert.equal(r.kind, b.kind ?? "bar");
    assert.equal(r.total.value, b.total ?? b.items.reduce((sum, p) => sum + p.value, 0));
    if (b.total_label) assert.equal(r.label, b.total_label);
  },
  steps(b, r) {
    assert.deepEqual(r.steps.map((s) => [s.when, s.text, s.note]), b.steps.map((s) => [said(s.when), said(s.text), said(s.note)]));
    for (const [i, s] of b.steps.entries()) if (s.state) assert.equal(r.steps[i].state, s.state);
  },
  items(b, r) {
    assert.deepEqual(r.items, b.items.map((x) => (typeof x === "object" ? { text: said(x.text), done: x.done ?? false, value: said(x.value), note: said(x.note) } : { text: said(x), done: false, value: "", note: "" })));
    assert.equal(r.check, b.items.some((x) => typeof x === "object" && "done" in x));
  },
  route(b, r) {
    for (const end of ["from", "to"]) assert.deepEqual(r[end], { code: said(b[end].code), name: said(b[end].name), time: said(b[end].time), note: said(b[end].note) });
    assert.equal(r.done, b.done ?? 0);
    assert.equal(r.via, said(b.via));
  },
  choice(b, r) {
    assert.deepEqual(r.options, b.options.map((o, i) => ({ id: said(o.id) || String(i), label: said(o.label), votes: o.votes ?? 0, note: said(o.note) })));
    assert.equal(r.picked, said(b.picked));
    if (b.picked) assert.ok(r.options.some((o) => o.id === r.picked));
  },
  text(b, r) {
    assert.equal(r.text, said(b.text).trim());
  },
};

test("a card of blocks the hub takes is drawn whole", { skip }, async () => {
  const { blocksOf } = await load("cards2/model");
  assert.ok(cases.valid.length > 0);
  const kinds = new Set();
  for (const c of cases.valid) {
    const read = blocksOf("blocks", dataOf(c));
    assert.deepEqual(read.map((b) => b.type), c.draws, c.name);
    for (const [i, b] of dataOf(c).blocks.entries()) {
      kinds.add(b.type);
      try {
        WHOLE[b.type](b, read[i]);
      } catch (e) {
        e.message = `${c.name}: ${e.message}`;
        throw e;
      }
    }
  }
  assert.deepEqual([...kinds].sort(), Object.keys(WHOLE).sort(), "every kind has a case");
});

test("a card of blocks the hub refuses is drawn as its case says, and never breaks the reader", { skip }, async () => {
  const { blocksOf } = await load("cards2/model");
  for (const c of cases.invalid) assert.deepEqual(blocksOf("blocks", dataOf(c)).map((b) => b.type), c.draws, c.name);
});
