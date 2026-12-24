// Formula results for the built-in spreadsheet editor (PO-2B), with no page: IronCalc itself (the real package, in
// Node) calculating a workbook the engine wrote, the results it gives as typed values (never formatted), the cached
// results it never overwrites (what it cannot calculate), incremental edits, the bridge that writes the results through
// `crates/office`'s `xlsx_set_formula_caches` (lazily, bounded, crash-safe), the worker client's timeout and disposal,
// and the session's post-apply pass, which keeps the undo steps the user's own.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadMany } from "./ts.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const OFFICE = resolve(here, "../src/deliverables/office");
const [B, C, W, S, J] = await loadMany([
  "deliverables/office/ironcalcBridge",
  "deliverables/office/ironcalcClient",
  "deliverables/office/wasmClient",
  "deliverables/office/editSession",
  "deliverables/office/opJournal",
]);

const code = (rel) =>
  readFileSync(resolve(OFFICE, rel), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

// The engine (`pill-office-wasm`, prebuilt) and IronCalc, both in Node.
const office = await import(pathToFileURL(join(OFFICE, "wasm/pill_office_wasm.js")).href);
office.initSync({ module: readFileSync(join(OFFICE, "wasm/pill_office_wasm_bg.wasm")) });
const require = createRequire(import.meta.url);
const icDir = dirname(require.resolve("@ironcalc/wasm-xlsx/package.json"));
const ironcalc = await import(pathToFileURL(join(icDir, "wasm.js")).href);
ironcalc.initSync({ module: readFileSync(join(icDir, "wasm_bg.wasm")) });
const loadModel = (bytes) => ironcalc.Model.fromXlsx(bytes, "Workbook", "en", "UTC", "en");

const S1 = { name: "Sheet1" };
const num = (value) => ({ type: "number", value });
const apply = (bytes, ops) => office.apply_operations(bytes, JSON.stringify(ops));
const inspect = (bytes) => office.inspect_document(bytes);

/** A budget: inputs, formulas written with no results (as an agent writes them), and an Excel-only formula whose result Excel cached. */
function budget() {
  let b = office.create_blank("xlsx");
  b = apply(b, [
    { op: "xlsx_set_cell_value", sheet: S1, cell: "A1", value: { type: "text", value: "Budget" } },
    { op: "xlsx_set_cell_value", sheet: S1, cell: "B1", value: num(40000) },
    { op: "xlsx_set_cell_value", sheet: S1, cell: "B2", value: num(25000) },
    { op: "xlsx_set_cell_formula", sheet: S1, cell: "B3", formula: "SUM(B1:B2)" },
    { op: "xlsx_set_cell_formula", sheet: S1, cell: "C3", formula: "B3/3" },
    { op: "xlsx_set_cell_formula", sheet: S1, cell: "D3", formula: "B3>60000" },
    { op: "xlsx_set_cell_formula", sheet: S1, cell: "E3", formula: "\"Total \"&B3" },
    { op: "xlsx_set_cell_formula", sheet: S1, cell: "F3", formula: "1/0" },
    { op: "xlsx_set_cell_formula", sheet: S1, cell: "G3", formula: "_xlfn.FOOBAR(B3)", cached_value: num(7) },
    { op: "xlsx_set_number_format", sheet: S1, range: "B3", format_code: "\"$\"#,##0.00" },
  ]);
  return b;
}

const byCell = (entries) => Object.fromEntries(entries.map((e) => [e.cell, e.value]));

describe("IronCalc calculates, CalcCore picks what to write", () => {
  test("a workbook read whole: typed results (never formatted), errors as Excel's, cached Excel-only results kept", () => {
    const bytes = budget();
    const core = new B.CalcCore(loadModel);
    const r = core.recalc({ key: "k1", prevKey: null, bytes, sheets: B.sheetScans(inspect(bytes)), edits: null });
    assert.equal(r.mode, "reload");
    assert.equal(r.truncated, false);
    const got = byCell(r.entries);
    // A currency format on B3 never reaches its cache: the number itself does.
    assert.deepEqual(got.B3, num(65000));
    assert.equal(got.C3.type, "number");
    assert.ok(Math.abs(got.C3.value - 65000 / 3) < 1e-9, String(got.C3.value));
    assert.deepEqual(got.D3, { type: "bool", value: true });
    assert.deepEqual(got.E3, { type: "text", value: "Total 65000" });
    assert.deepEqual(got.F3, { type: "error", value: "#DIV/0!" });
    // IronCalc cannot calculate it: Excel's cached 7 stays.
    assert.equal(got.G3, undefined);
    core.dispose();
  });

  test("an edit is applied incrementally on the model keyed by the bytes it was made on; only changed results are sent", () => {
    const bytes = budget();
    const core = new B.CalcCore(loadModel);
    const first = core.recalc({ key: "k1", prevKey: null, bytes, sheets: B.sheetScans(inspect(bytes)), edits: null });
    core.commit(true, "k1+caches");
    const edits = B.editsOf([{ op: "xlsx_set_cell_value", sheet: S1, cell: "B2", value: num(35000) }]);
    const second = core.recalc({ key: "k2", prevKey: "k1+caches", bytes, sheets: [], edits });
    assert.equal(second.mode, "incremental");
    const got = byCell(second.entries);
    assert.deepEqual(got.B3, num(75000));
    assert.deepEqual(got.E3, { type: "text", value: "Total 75000" });
    // Unchanged results are not sent again.
    assert.equal(got.F3, undefined);
    assert.equal(got.D3, undefined);
    assert.ok(first.entries.length > second.entries.length);
    // A model keyed by other bytes is read again.
    const third = core.recalc({ key: "k3", prevKey: "elsewhere", bytes, sheets: B.sheetScans(inspect(bytes)), edits });
    assert.equal(third.mode, "reload");
    core.dispose();
  });

  test("a new formula is calculated from its first edit; dispose frees the model", () => {
    const bytes = budget();
    let freed = 0;
    const core = new B.CalcCore((b) => {
      const m = loadModel(b);
      const free = m.free.bind(m);
      m.free = () => {
        freed++;
        free();
      };
      return m;
    });
    core.recalc({ key: "k1", prevKey: null, bytes, sheets: B.sheetScans(inspect(bytes)), edits: null });
    core.commit(true, "k1");
    const r = core.recalc({ key: "k2", prevKey: "k1", bytes, sheets: [], edits: B.editsOf([{ op: "xlsx_set_cell_formula", sheet: S1, cell: "H1", formula: "=B1*2" }]) });
    assert.deepEqual(byCell(r.entries).H1, num(80000));
    core.dispose();
    assert.equal(freed, 1);
    assert.equal(core.current, null);
  });
});

describe("what edits IronCalc is typed", () => {
  test("values, formulas and clears map to input; anything structural reads the workbook again", () => {
    assert.deepEqual(
      B.editsOf([
        { op: "xlsx_set_cell_value", sheet: S1, cell: "A1", value: { type: "text", value: "=not a formula" } },
        { op: "xlsx_set_cell_value", sheet: S1, cell: "A2", value: num(1.5) },
        { op: "xlsx_set_cell_value", sheet: S1, cell: "A3", value: { type: "bool", value: false } },
        { op: "xlsx_set_cell_formula", sheet: S1, cell: "A4", formula: "SUM(A2:A3)" },
        { op: "xlsx_clear_cell", sheet: S1, cell: "A5" },
        { op: "xlsx_set_cell_style", sheet: S1, range: "A1", style: { bold: true } },
      ]),
      [
        { sheet: "Sheet1", cell: "A1", input: "'=not a formula" },
        { sheet: "Sheet1", cell: "A2", input: "1.5" },
        { sheet: "Sheet1", cell: "A3", input: "FALSE" },
        { sheet: "Sheet1", cell: "A4", input: "=SUM(A2:A3)" },
        { sheet: "Sheet1", cell: "A5", input: null },
      ],
    );
    assert.equal(B.editsOf([{ op: "xlsx_insert_rows", sheet: S1, row: 2, count: 1 }]), null);
    assert.equal(B.editsOf([{ op: "xlsx_set_cell_value", sheet: { index: 0 }, cell: "A1", value: num(1) }]), null);
    assert.equal(B.refusedCell("patch 0: precondition failed: 'Sales'!B4 is not a formula cell"), "Sales!B4");
    assert.equal(B.refusedCell("patch 0: unsupported: 'Q1 ''26'!C3 holds a rich value"), "Q1 '26!C3");
    assert.equal(B.refusedCell("something else"), null);
  });
});

// ------------------------------------------------------------------------------------------------- the bridge

function fakeClient(answer) {
  const c = {
    requests: [],
    commits: [],
    disposed: 0,
    async recalc(req) {
      c.requests.push(req);
      return answer(req);
    },
    commit(written, key, dropped = []) {
      c.commits.push({ written, key, dropped: [...dropped] });
    },
    dispose() {
      c.disposed++;
    },
  };
  return c;
}

const view = (formulas, extra = {}) => ({
  bytes: new Uint8Array([1, 2, 3]),
  inspection: { kind: "xlsx", base_hash: "h0", workbook: { sheets: [{ name: "S", kind: "worksheet", used_range: "A1:B2", formula_count: formulas }], total_formula_count: formulas, full_calc_on_load: true, ...extra } },
});

function fakeOffice({ refuse = () => null } = {}) {
  const e = {
    batches: [],
    async applyOperationsDetailed(bytes, batch) {
      e.batches.push(batch);
      const r = refuse(batch);
      if (r) throw new W.OfficeRefusal(r);
      return { bytes: new Uint8Array([9, ...bytes]), base_hash: batch.base_hash, result_hash: "h1", modified_parts: [], added_parts: [], removed_parts: [], untouched_verified: 0, recalc_on_load: false, changes: { changes: [] } };
    },
    async inspectDocument(bytes) {
      return { kind: "xlsx", base_hash: `h${bytes.length}`, workbook: { sheets: [], total_formula_count: 1 } };
    },
  };
  return e;
}

describe("IronCalcBridge", () => {
  test("lazy: a workbook with no formula never starts the worker, until one is staged", async () => {
    let made = 0;
    const client = fakeClient(() => ({ entries: [], mode: "reload", truncated: false }));
    const bridge = new B.IronCalcBridge(fakeOffice(), () => (made++, client));
    assert.equal(await bridge.postApply(view(0), { prev: null, ops: [{ op: "xlsx_set_cell_value", sheet: { name: "S" }, cell: "A1", value: num(1) }], incremental: true }), null);
    assert.equal(await bridge.project(view(0)), null);
    assert.equal(made, 0);
    assert.equal(bridge.started, false);
    const docx = { ...view(3), inspection: { ...view(3).inspection, kind: "docx" } };
    assert.equal(await bridge.project(docx), null);
    assert.equal(made, 0);
    const out = await bridge.postApply(view(0), { prev: null, ops: [{ op: "xlsx_set_cell_formula", sheet: { name: "S" }, cell: "A1", formula: "1+1" }], incremental: true });
    assert.equal(made, 1);
    assert.equal(out.recalculated, true);
  });

  test("results go through one xlsx_set_formula_caches; a refused cell is left out and the rest tried again", async () => {
    const entries = [
      { sheet: "S", cell: "A1", value: num(2) },
      { sheet: "S", cell: "B4", value: num(3) },
    ];
    const client = fakeClient(() => ({ entries, mode: "reload", truncated: false }));
    const eng = fakeOffice({ refuse: (b) => (b.ops[0].entries.some((e) => e.cell === "B4") ? { code: "precondition_failed", op_index: 0, op: "xlsx_set_formula_caches", message: "patch 0: precondition failed: 'S'!B4 is not a formula cell" } : null) });
    const bridge = new B.IronCalcBridge(eng, () => client);
    const v = view(2);
    const out = await bridge.postApply(v, { prev: { ...v, inspection: { ...v.inspection, base_hash: "hp" } }, ops: [{ op: "xlsx_set_cell_value", sheet: { name: "S" }, cell: "A9", value: num(1) }], incremental: true });
    assert.equal(eng.batches.length, 2);
    assert.deepEqual(eng.batches[0], { base_hash: "h0", ops: [{ op: "xlsx_set_formula_caches", entries: entries.map((e) => ({ sheet: { name: "S" }, cell: e.cell, value: e.value })) }] });
    assert.deepEqual(eng.batches[1].ops[0].entries.map((e) => e.cell), ["A1"]);
    assert.equal(out.recalculated, true);
    assert.deepEqual([...out.bytes], [9, 1, 2, 3]);
    assert.deepEqual(client.commits.at(-1), { written: true, key: "h4", dropped: ["S!B4"] });
    // Incremental: the edit and the bytes it was made on.
    assert.equal(client.requests[0].prevKey, "hp");
    assert.deepEqual(client.requests[0].edits, [{ sheet: "S", cell: "A9", input: "1" }]);
    assert.deepEqual(client.requests[0].sheets, [{ name: "S", range: "A1:B2", formulas: 2 }]);
  });

  test("soft fallback: a failed or timed-out calculation keeps the view; two in a row stop it for the file", async () => {
    let calls = 0;
    const client = fakeClient(() => {
      calls++;
      throw new Error("The calculation took too long");
    });
    const bridge = new B.IronCalcBridge(fakeOffice(), () => client);
    const keyed = (k) => ({ ...view(1), inspection: { ...view(1).inspection, base_hash: k } });
    assert.equal(await bridge.project(keyed("a")), null);
    assert.equal(bridge.off, false);
    // The same bytes are not tried again (a read-only redraw after a failed edit pass, P2-1).
    assert.equal(await bridge.project(keyed("a")), null);
    assert.equal(calls, 1);
    assert.equal(await bridge.project(keyed("b")), null);
    assert.equal(bridge.off, true);
    assert.equal(await bridge.project(keyed("c")), null);
    assert.equal(calls, 2);
    bridge.dispose();
    assert.equal(client.disposed, 1);
  });

  test("a view to show recalculated: its file asks for it and has formulas, and no pass ran on it yet", () => {
    assert.equal(B.wantsProjection(view(1)), true);
    assert.equal(B.wantsProjection(view(0)), false);
    assert.equal(B.wantsProjection(view(1, { full_calc_on_load: false })), false);
    assert.equal(B.wantsProjection({ ...view(1), recalculated: true }), false);
  });
});

// ------------------------------------------------------------------------------------------------- the worker client

function fakeWorker(answer) {
  const w = {
    sent: [],
    terminated: false,
    onmessage: null,
    onerror: null,
    postMessage(msg, transfer) {
      w.sent.push({ msg, transfer });
      const a = answer(msg);
      if (a) queueMicrotask(() => w.onmessage?.({ data: { id: msg.id, ...a } }));
    },
    terminate() {
      w.terminated = true;
    },
  };
  return w;
}

describe("IronCalcClient", () => {
  const req = { key: "k", prevKey: null, bytes: new Uint8Array([5, 6]), sheets: [], edits: null };

  test("bytes are copied and transferred; a result comes back", async () => {
    const workers = [];
    const c = new C.IronCalcClient(() => {
      const w = fakeWorker((m) => (m.type === "recalc" ? { ok: true, result: { entries: [], mode: "reload", truncated: false } } : null));
      workers.push(w);
      return w;
    });
    assert.deepEqual(await c.recalc(req), { entries: [], mode: "reload", truncated: false });
    const sent = workers[0].sent[0];
    assert.notEqual(sent.msg.req.bytes, req.bytes);
    assert.equal(sent.transfer[0], sent.msg.req.bytes.buffer);
    assert.deepEqual([...req.bytes], [5, 6]);
    assert.equal(c.spawned, 1);
  });

  test("bounded: no answer in time ends the worker; the next call starts a fresh one", async () => {
    const workers = [];
    // The worker starts IronCalc, then never answers: the calculation's own bound ends it.
    const c = new C.IronCalcClient(() => {
      const w = fakeWorker((m) => (m.type === "recalc" ? { started: true } : null));
      workers.push(w);
      return w;
    }, 20, 1_000);
    await assert.rejects(c.recalc(req), /too long/);
    assert.equal(workers[0].terminated, true);
    assert.equal(c.live, false);
    await assert.rejects(c.recalc(req), /too long/);
    assert.equal(c.spawned, 2);
  });

  test("dispose frees the model in the worker and ends it; five opens and closes leave no worker running", async () => {
    const workers = [];
    for (let i = 0; i < 5; i++) {
      const c = new C.IronCalcClient(() => {
        const w = fakeWorker((m) => (m.type === "recalc" ? { ok: true, result: { entries: [], mode: "reload", truncated: false } } : null));
        workers.push(w);
        return w;
      });
      await c.recalc(req);
      c.dispose();
      assert.equal(c.live, false);
      await assert.rejects(c.recalc(req), /closed/);
    }
    assert.equal(workers.length, 5);
    for (const w of workers) {
      assert.equal(w.terminated, true);
      assert.ok(w.sent.some((s) => s.msg.type === "dispose"));
    }
  });
});

// ------------------------------------------------------------------------------------------------- the session

function memoryStorage() {
  const m = new Map();
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
}

/** An engine whose document is a list of applied cells and caches. */
function listEngine() {
  const enc = (list) => new TextEncoder().encode(JSON.stringify(list));
  const dec = (bytes) => JSON.parse(new TextDecoder().decode(bytes));
  return {
    enc,
    dec,
    engine: {
      async inspectDocument(bytes) {
        const list = dec(bytes);
        return { kind: "xlsx", base_hash: `h:${list.join(",")}`, workbook: { sheets: [], total_formula_count: 1 } };
      },
      async applyOperationsDetailed(bytes, batch) {
        const list = [...dec(bytes), ...batch.ops.map((o) => (o.op === "xlsx_set_formula_caches" ? `cache(${o.entries.map((e) => e.cell).join("+")})` : o.cell))];
        return { bytes: enc(list), changes: { changes: [] } };
      },
    },
  };
}

describe("the session's post-apply pass", () => {
  const KEY = { deliverableId: "del_1", baseRevisionId: "rev_1", baseSha256: "cd".repeat(32) };
  const setOp = (cell) => ({ op: "xlsx_set_cell_value", sheet: { name: "S" }, cell, value: num(1) });

  test("recalculated results replace the view; the steps and their journal stay the user's edits", async () => {
    const { engine, enc, dec } = listEngine();
    const store = memoryStorage();
    const { session } = await S.OfficeEditSession.open(enc([]), engine, new J.OpJournal(KEY, store));
    const seen = [];
    const off = session.setPostApply(async (v, ctx) => {
      seen.push({ incremental: ctx.incremental, ops: ctx.ops.map((o) => o.cell), prev: ctx.prev ? dec(ctx.prev.bytes) : null });
      const out = await engine.applyOperationsDetailed(v.bytes, { ops: [{ op: "xlsx_set_formula_caches", entries: [{ cell: "C1" }] }] });
      return { bytes: out.bytes, inspection: await engine.inspectDocument(out.bytes), recalculated: true };
    });
    assert.deepEqual(await session.stage({ label: "Edit A1", ops: [setOp("A1")] }), { ok: true });
    assert.deepEqual(dec(session.view.bytes), ["A1", "cache(C1)"]);
    assert.equal(session.view.recalculated, true);
    assert.deepEqual(session.stagedSteps, [{ label: "Edit A1", ops: [setOp("A1")] }]);
    assert.ok(!store.m.values().next().value.includes("xlsx_set_formula_caches"), "the journal holds the user's edits only");
    await session.stage({ label: "Edit A2", ops: [setOp("A2")] });
    assert.deepEqual(dec(session.view.bytes), ["A1", "cache(C1)", "A2", "cache(C1)"]);
    // Undo rebuilds from the base: the pass runs again on the whole of it.
    await session.undo();
    assert.deepEqual(dec(session.view.bytes), ["A1", "cache(C1)"]);
    assert.deepEqual(seen.map((s) => s.incremental), [true, true, false]);
    assert.deepEqual(seen[1].prev, ["A1", "cache(C1)"]);
    // Back to the base: no pass, the file as it is.
    await session.undo();
    assert.deepEqual(dec(session.view.bytes), []);
    assert.equal(session.dirty, false);
    off();
    await session.stage({ label: "Edit A3", ops: [setOp("A3")] });
    assert.deepEqual(dec(session.view.bytes), ["A3"]);
  });

  test("a pass that fails or gives nothing keeps the view the edit made", async () => {
    const { engine, enc, dec } = listEngine();
    const { session } = await S.OfficeEditSession.open(enc([]), engine, new J.OpJournal(KEY, memoryStorage()));
    session.setPostApply(async () => {
      throw new Error("trap");
    });
    assert.deepEqual(await session.stage({ label: "Edit A1", ops: [setOp("A1")] }), { ok: true });
    assert.deepEqual(dec(session.view.bytes), ["A1"]);
    const remove = session.setPostApply(async () => null);
    await session.stage({ label: "Edit A2", ops: [setOp("A2")] });
    assert.deepEqual(dec(session.view.bytes), ["A1", "A2"]);
    // A remover only removes its own pass.
    const other = async () => null;
    session.setPostApply(other);
    remove();
    assert.equal(session.dirty, true);
  });
});

// ------------------------------------------------------------------------------------------------- the code itself

describe("calc-only, local and lazy", () => {
  test("IronCalc never writes a file, loads from the build, and needs no shared memory", () => {
    for (const f of ["ironcalc.worker.ts", "ironcalcClient.ts", "ironcalcBridge.ts", "SpreadsheetEditor.tsx", "editSession.ts"]) {
      const src = code(f);
      assert.doesNotMatch(src, /toXlsx\s*\(/, `${f} calls toXlsx()`);
      assert.doesNotMatch(src, /SharedArrayBuffer|Atomics\.|crossOriginIsolated/, f);
      assert.doesNotMatch(src, /https?:\/\//, `${f} names a remote address`);
    }
    const worker = code("ironcalc.worker.ts");
    assert.match(worker, /@ironcalc\/wasm-xlsx\/wasm_bg\.wasm\?url/);
    assert.match(worker, /new URL\(wasmUrl, import\.meta\.url\)/);
    assert.match(code("ironcalcClient.ts"), /new Worker\(new URL\("\.\/ironcalc\.worker\.ts", import\.meta\.url\), \{ type: "module"/);
  });

  test("only the spreadsheet editor starts it; no editor writes through the drawing engine", () => {
    for (const f of ["DocumentEditor.tsx", "PresentationEditor.tsx", "OfficeView.tsx"]) assert.doesNotMatch(code(f), /ironcalc/i, f);
    const sheet = code("SpreadsheetEditor.tsx");
    assert.match(sheet, /setPostApply\(bridge\.postApply\)/);
    assert.match(sheet, /bridge\.dispose\(\)/);
    assert.doesNotMatch(sheet, /"xlsx\.(set|format|undo|redo|sheetOp|bookOp)"/);
  });

  test("IronCalc is pinned exactly", () => {
    const pkg = JSON.parse(readFileSync(resolve(here, "../package.json"), "utf8"));
    assert.equal(pkg.dependencies["@ironcalc/wasm-xlsx"], "0.9.1");
  });
});

// ------------------------------------------------------------------------------------------------- budgets

describe("IronCalc's cost (measured and said; PO-2B handoff figures)", () => {
  test("module size, warm start and a 20,000-cell workbook recalculated", async () => {
    const { gzipSync, brotliCompressSync, constants } = await import("node:zlib");
    const wasm = readFileSync(join(icDir, "wasm_bg.wasm"));
    const glue = readFileSync(join(icDir, "wasm.js"));
    const sizes = {
      wasm_raw: wasm.length,
      wasm_gzip: gzipSync(wasm, { level: 9 }).length,
      wasm_brotli: brotliCompressSync(wasm, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length,
      glue_raw: glue.length,
    };
    // Warm: the module already started (as in a worker that has calculated once), a small workbook read and calculated.
    const small = budget();
    let t = performance.now();
    const warm = loadModel(small);
    warm.evaluate();
    const warmMs = performance.now() - t;
    warm.free();
    // 2,000 rows × 10 columns: inputs, and a formula per row.
    let b = office.create_blank("xlsx");
    const ops = [];
    for (let r = 1; r <= 2000; r++) {
      for (let c = 0; c < 9; c++) ops.push({ op: "xlsx_set_cell_value", sheet: S1, cell: `${"ABCDEFGHI"[c]}${r}`, value: num(r * (c + 1)) });
      ops.push({ op: "xlsx_set_cell_formula", sheet: S1, cell: `J${r}`, formula: `SUM(A${r}:I${r})` });
      if (ops.length >= 900) b = apply(b, ops.splice(0));
    }
    if (ops.length) b = apply(b, ops.splice(0));
    const before = process.memoryUsage().rss;
    t = performance.now();
    const core = new B.CalcCore(loadModel);
    const r = core.recalc({ key: "big", prevKey: null, bytes: b, sheets: B.sheetScans(inspect(b)), edits: null });
    const bigMs = performance.now() - t;
    const rssMb = (process.memoryUsage().rss - before) / 1048576;
    t = performance.now();
    core.commit(true, "big");
    const inc = core.recalc({ key: "big2", prevKey: "big", bytes: b, sheets: [], edits: [{ sheet: "Sheet1", cell: "A1", input: "5" }] });
    const incMs = performance.now() - t;
    core.dispose();
    console.log(`PO2B_BUDGET ${JSON.stringify({ ...sizes, warm_open_eval_ms: Math.round(warmMs), grid_20k_reload_ms: Math.round(bigMs), grid_20k_incremental_ms: Math.round(incMs), grid_20k_rss_delta_mb: Math.round(rssMb), results: r.entries.length, incremental: inc.entries.length })}`);
    assert.equal(r.entries.length, 2000);
    assert.equal(inc.mode, "incremental");
    assert.deepEqual(inc.entries, [{ sheet: "Sheet1", cell: "J1", value: num(5 + 2 + 3 + 4 + 5 + 6 + 7 + 8 + 9) }]);
    // Hard cap from the spec: IronCalc's module at most 1.5 MB gzip.
    assert.ok(sizes.wasm_gzip <= 1.5 * 1024 * 1024, `IronCalc gzip ${sizes.wasm_gzip}`);
    // Well inside the 5 s bound the editor gives a recalculation.
    assert.ok(bigMs < B.RECALC_TIMEOUT_MS, `20k grid ${bigMs} ms`);
  });
});

// ------------------------------------------------------------------------------------------------- Step 4

describe("Step 4: raw results after retyping, batched edits, Excel's results kept, refusals by sheet", () => {
  test("P1-1: a formula retyped over a date precedent caches the number, never its date shown", () => {
    let b = office.create_blank("xlsx");
    b = apply(b, [
      { op: "xlsx_set_cell_value", sheet: S1, cell: "A3", value: num(46373) },
      { op: "xlsx_set_number_format", sheet: S1, range: "A3", format_code: "m/d/yyyy" },
      { op: "xlsx_set_cell_value", sheet: S1, cell: "B5", value: num(21) },
      { op: "xlsx_set_cell_formula", sheet: S1, cell: "C5", formula: "B5*2", cached_value: num(42) },
      { op: "xlsx_set_cell_value", sheet: S1, cell: "A2", value: num(1234.5) },
      { op: "xlsx_set_number_format", sheet: S1, range: "A2", format_code: "\"$\"#,##0.00" },
    ]);
    const core = new B.CalcCore(loadModel);
    core.recalc({ key: "k1", prevKey: null, bytes: b, sheets: B.sheetScans(inspect(b)), edits: null });
    core.commit(true, "k1");
    const r = core.recalc({ key: "k2", prevKey: "k1", bytes: b, sheets: [], edits: B.editsOf([{ op: "xlsx_set_cell_formula", sheet: S1, cell: "C5", formula: "A3+7" }]) });
    assert.equal(r.mode, "incremental");
    assert.deepEqual(byCell(r.entries).C5, num(46380));
    core.commit(true, "k2");
    const money = core.recalc({ key: "k3", prevKey: "k2", bytes: b, sheets: [], edits: B.editsOf([{ op: "xlsx_set_cell_formula", sheet: S1, cell: "C5", formula: "A2*2" }]) });
    assert.deepEqual(byCell(money.entries).C5, num(2469));
    core.dispose();
  });

  test("P2-1: a batch of edits is typed with evaluation paused, then evaluated once", () => {
    const bytes = budget();
    const calls = [];
    const core = new B.CalcCore((x) => {
      const m = loadModel(x);
      for (const name of ["pauseEvaluation", "resumeEvaluation", "evaluate"]) {
        const f = m[name].bind(m);
        m[name] = () => {
          calls.push(name);
          f();
        };
      }
      return m;
    });
    core.recalc({ key: "k1", prevKey: null, bytes, sheets: B.sheetScans(inspect(bytes)), edits: null });
    core.commit(true, "k1");
    calls.length = 0;
    const edits = B.editsOf(Array.from({ length: 50 }, (_, i) => ({ op: "xlsx_set_cell_value", sheet: S1, cell: `K${i + 1}`, value: num(i) })));
    core.recalc({ key: "k2", prevKey: "k1", bytes, sheets: [], edits });
    assert.deepEqual(calls, ["pauseEvaluation", "resumeEvaluation", "evaluate"]);
    core.dispose();
  });

  test("P2-2: a result Excel cached that IronCalc disagrees with before any edit (inside IFERROR too) is kept", () => {
    let b = office.create_blank("xlsx");
    b = apply(b, [
      { op: "xlsx_set_cell_value", sheet: S1, cell: "B1", value: num(1) },
      { op: "xlsx_set_cell_formula", sheet: S1, cell: "D1", formula: "IFERROR(_xlfn.FOOBAR(B1),0)", cached_value: num(7) },
      { op: "xlsx_set_cell_formula", sheet: S1, cell: "E1", formula: "B1*2", cached_value: num(2) },
    ]);
    const sheets = B.sheetScans(inspect(b));
    const core = new B.CalcCore(loadModel);
    // An edit with the bytes before it: those are read first, and D1 is seen to differ.
    const edits = B.editsOf([{ op: "xlsx_set_cell_value", sheet: S1, cell: "B1", value: num(5) }]);
    const r = core.recalc({ key: "k2", prevKey: "k1", prevBytes: b, prevSheets: sheets, bytes: b, sheets, edits });
    assert.equal(r.mode, "incremental");
    const got = byCell(r.entries);
    assert.equal(got.D1, undefined, "Excel's 7 is kept");
    assert.deepEqual(got.E1, num(10));
    core.commit(true, "k2");
    // The person retypes D1: their formula, their result.
    const again = core.recalc({ key: "k3", prevKey: "k2", bytes: b, sheets: [], edits: B.editsOf([{ op: "xlsx_set_cell_formula", sheet: S1, cell: "D1", formula: "B1+1" }]) });
    assert.deepEqual(byCell(again.entries).D1, num(6));
    core.dispose();
  });

  test("P2-3: refusals name the sheet; a refused cell is left out on that sheet only, remembered, and never stored as written", async () => {
    const entries = [
      { sheet: "S", cell: "B4", value: num(1) },
      { sheet: "T", cell: "B4", value: num(2) },
    ];
    const client = fakeClient(() => ({ entries, mode: "reload", truncated: false }));
    const eng = fakeOffice({ refuse: (b) => (b.ops[0].entries.some((e) => e.sheet.name === "S" && e.cell === "B4") ? { code: "unsupported", op_index: 0, op: "xlsx_set_formula_caches", message: "patch 0: unsupported: 'S'!B4 holds a rich value" } : null) });
    const bridge = new B.IronCalcBridge(eng, () => client);
    const keyed = (k) => ({ ...view(2), inspection: { ...view(2).inspection, base_hash: k } });
    await bridge.project(keyed("a"));
    assert.deepEqual(eng.batches.map((x) => x.ops[0].entries.map((e) => `${e.sheet.name}!${e.cell}`)), [["S!B4", "T!B4"], ["T!B4"]]);
    assert.deepEqual(client.commits.at(-1).dropped, ["S!B4"]);
    // Remembered: the next recalculation sends T!B4 alone, at once.
    await bridge.project(keyed("b"));
    assert.deepEqual(eng.batches.slice(2).map((x) => x.ops[0].entries.map((e) => `${e.sheet.name}!${e.cell}`)), [["T!B4"]]);
  });

  test("P2-7: a read-only view's worker ends once it is drawn", async () => {
    const client = fakeClient(() => ({ entries: [], mode: "reload", truncated: false }));
    const bridge = new B.IronCalcBridge(fakeOffice(), () => client);
    await bridge.project(view(1), { release: true });
    assert.equal(client.disposed, 1);
    assert.equal(bridge.started, false);
    assert.equal(bridge.off, false, "a later edit may start a fresh one");
  });

  test("P2-1: the calculation's bound starts once IronCalc has started; starting has a bound of its own", async () => {
    const silent = new C.IronCalcClient(() => fakeWorker(() => null), 20, 40);
    await assert.rejects(silent.recalc({ key: "k", prevKey: null, bytes: new Uint8Array([1]), sheets: [], edits: null }), /did not start/);
    const slow = new C.IronCalcClient(() => fakeWorker((m) => (m.type === "recalc" ? { started: true } : null)), 20, 5_000);
    await assert.rejects(slow.recalc({ key: "k", prevKey: null, bytes: new Uint8Array([1]), sheets: [], edits: null }), /took too long/);
  });
});

// ------------------------------------------------------------------------------------------------- Extra Round 1

describe("Extra Round 1: only unknown functions are guarded; warm start; no stale bytes sent", () => {
  test("P1-7: IronCalc writes the functions it knows in capitals; only lower-cased calls are guarded", () => {
    assert.equal(B.callsUnknownFunction("=IFERROR(_xlfn.foobar(B1),0)"), true);
    assert.equal(B.callsUnknownFunction("=_xlfn.image(\"x\")"), true);
    assert.equal(B.callsUnknownFunction("=SUM(B1:B2)+TODAY()"), false);
    assert.equal(B.callsUnknownFunction("=XLOOKUP(1,A1:A2,B1:B2)"), false);
    // Not looked into: text, quoted sheet names, structured references.
    assert.equal(B.callsUnknownFunction('=CONCAT("fn(x)",\'my sheet(1)\'!A1,Sales[q(1)])'), false);
    // As IronCalc gives back what it was given.
    const m = new ironcalc.Model("Book", "en", "UTC", "en");
    m.setUserInput(0, 1, 1, "=_xlfn.FOOBAR(1)");
    m.setUserInput(0, 2, 1, "=SUM(1,2)");
    assert.equal(B.callsUnknownFunction(m.getCellContent(0, 1, 1)), true);
    assert.equal(B.callsUnknownFunction(m.getCellContent(0, 2, 1)), false);
    m.free();
  });

  test("P1-7a: a stale cache of a formula IronCalc knows is recalculated on the first edit, never frozen", () => {
    let b = office.create_blank("xlsx");
    b = apply(b, [
      { op: "xlsx_set_cell_value", sheet: S1, cell: "B1", value: num(40000) },
      { op: "xlsx_set_cell_value", sheet: S1, cell: "B2", value: num(35000) },
      { op: "xlsx_set_cell_formula", sheet: S1, cell: "B3", formula: "SUM(B1:B2)", cached_value: num(65000) },
    ]);
    const sheets = B.sheetScans(inspect(b));
    const core = new B.CalcCore(loadModel);
    const r = core.recalc({ key: "k2", prevKey: "k1", prevBytes: b, prevSheets: sheets, bytes: b, sheets, edits: B.editsOf([{ op: "xlsx_set_cell_value", sheet: S1, cell: "B1", value: num(50000) }]) });
    assert.deepEqual(byCell(r.entries).B3, num(85000));
    core.dispose();
  });

  test("P1-7b: a volatile formula cached on another day follows the edit", () => {
    let b = office.create_blank("xlsx");
    b = apply(b, [
      { op: "xlsx_set_cell_value", sheet: S1, cell: "A1", value: num(50000) },
      { op: "xlsx_set_cell_formula", sheet: S1, cell: "B1", formula: "A1-TODAY()", cached_value: num(123) },
    ]);
    const sheets = B.sheetScans(inspect(b));
    const core = new B.CalcCore(loadModel);
    const r = core.recalc({ key: "k2", prevKey: "k1", prevBytes: b, prevSheets: sheets, bytes: b, sheets, edits: B.editsOf([{ op: "xlsx_set_cell_value", sheet: S1, cell: "A1", value: num(50100) }]) });
    const now = new Date();
    const today = (Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - Date.UTC(1899, 11, 30)) / 86_400_000;
    const got = byCell(r.entries).B1;
    assert.equal(got?.type, "number");
    // Within a day of the edge (a test run across UTC midnight).
    assert.ok(Math.abs(got.value - (50100 - today)) <= 1, JSON.stringify(got));
    core.dispose();
  });

  test("P2-11: an editable workbook with formulas warms IronCalc without waiting; none without formulas", () => {
    let warmed = 0;
    let made = 0;
    const client = { ...fakeClient(() => ({ entries: [], mode: "reload", truncated: false })), warm: () => void warmed++ };
    const bridge = new B.IronCalcBridge(fakeOffice(), () => (made++, client));
    bridge.warm(view(0));
    assert.equal(made, 0);
    bridge.warm(view(3));
    assert.equal(made, 1);
    assert.equal(warmed, 1);
    assert.equal(bridge.started, true);
    bridge.dispose();
    bridge.warm(view(3));
    assert.equal(warmed, 1, "never after dispose");
    // The client starts its worker and asks it to start IronCalc; nothing waits for an answer.
    const workers = [];
    const c = new C.IronCalcClient(() => {
      const w = fakeWorker(() => null);
      workers.push(w);
      return w;
    });
    c.warm();
    assert.equal(workers.length, 1);
    assert.deepEqual(workers[0].sent.map((x) => x.msg.type), ["warm"]);
    c.dispose();
    assert.equal(workers[0].terminated, true);
  });

  test("m2: the bytes before an edit go along only with edits typed in", async () => {
    const client = fakeClient(() => ({ entries: [], mode: "reload", truncated: false }));
    const bridge = new B.IronCalcBridge(fakeOffice(), () => client);
    const v = view(2);
    const prev = { ...v, inspection: { ...v.inspection, base_hash: "hp" } };
    await bridge.postApply(v, { prev, ops: [{ op: "xlsx_insert_rows", sheet: { name: "S" }, row: 2, count: 1 }], incremental: true });
    assert.equal(client.requests[0].edits, null);
    assert.equal(client.requests[0].prevBytes, null);
    await bridge.postApply({ ...v, inspection: { ...v.inspection, base_hash: "h9" } }, { prev: { ...prev, inspection: { ...prev.inspection, base_hash: "hq" } }, ops: [{ op: "xlsx_set_cell_value", sheet: { name: "S" }, cell: "A1", value: num(1) }], incremental: true });
    assert.ok(client.requests[1].prevBytes instanceof Uint8Array);
  });
});
