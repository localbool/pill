// A reply's `table` block names tasks, threads and the rest by their ids: each cell draws them as the same live chips
// a message does (`EntityChip`), against a real hub. A task's chip says where it stands and follows it as it closes; a
// running thread's chip turns its ring; a list of them wraps as chips, not as "a, b"; an id that names nothing stays
// as written; a press opens what it names and a pause shows its card; a column of them sorts by title; and the whole
// table asks the hub once, not once per chip.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const RAW_ID = /\b(?:prj|out|itm|thr|ask|pag|wk|rtn|bpo)_[0-9A-HJKMNP-TV-Z]{26}\b/;
/** Well formed, naming nothing: the hub says it does not resolve. */
const NOBODY = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAX";

/** Where the table is drawn: a thread's box, fixed in view above the app. */
const BOX = `(document.querySelector('#tbox') ?? (() => { const b = document.createElement('div'); b.id = 'tbox'; b.className = 'th'; b.style.cssText = 'position:fixed;top:80px;left:380px;width:680px;max-height:780px;overflow:auto;z-index:5;padding:12px;background:var(--ground)'; document.body.append(b); return b; })())`;

/** The page's copy of a row, changed as a sync update changes it (as `pillpal-card.test.mjs` does), for watchers made after. */
const ROWS = `(() => {
  if (window.__patchRow) return true;
  const p = __pill.the();
  const over = new Map();
  const watching = new Set();
  const merged = (kind, key, r) => { const o = over.get(kind + '|' + key); return r && o ? { ...r, ...o } : r; };
  const row = p.row.bind(p), watch = p.watchRow.bind(p);
  p.row = (kind, key) => merged(kind, key, row(kind, key));
  p.watchRow = (kind, key, fn) => {
    const w = { kind, key, fn };
    watching.add(w);
    const stop = watch(kind, key, (r) => fn(merged(kind, key, r)));
    return () => { watching.delete(w); stop(); };
  };
  window.__patchRow = (kind, key, patch) => {
    over.set(kind + '|' + key, { ...(over.get(kind + '|' + key) || {}), ...patch });
    let told = 0;
    for (const w of watching) if (w.kind === kind && w.key === key) { w.fn(merged(kind, key, row(kind, key))); told++; }
    return told;
  };
  return true;
})()`;

/** Every `entities.resolve` read the page makes from now on, with the ids it asks. */
const COUNT_READS = `(() => { const p = __pill.the(); if (p.__counted) return true; p.__counted = true; const o = p.read.bind(p); window.__reads = []; p.read = (n, a) => { if (n === 'entities.resolve') window.__reads.push([...(a?.ids ?? [])]); return o(n, a); }; return true; })()`;

const centre = (app, expression) => app.run(`(() => { const e = ${expression}; e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
const CARD = `document.querySelector('[data-slot=hover-card-content].ehc[data-open]')`;

test("a table block's cells draw live entity chips: state, ring, lists, unknown ids, open, card, title sort, one read", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    const outcome = rows(app.hub, "outcome").find((o) => o.title === "Companion app v1" && !o.parent);
    const discussion = rows(app.hub, "thread").find((t) => t.title === "Client address in the dashboard");
    assert.ok(outcome && discussion, "the lean seed's outcome and discussion");
    const project = outcome.project;
    const file = (title) => cmd(app.hub, "item.file", { project, outcome: outcome.id, title, closes_on: { kind: "manual" } }).result.output.item;
    const zeta = file("Zeta: wire the table chips");
    const alpha = file("Alpha: read the table docs");
    const mid = file("Mid: sort by title");
    // Twenty tasks closed before the table is drawn: none is in the device's copy, so each is the hub's to say.
    const closed = Array.from({ length: 20 }, (_, i) => file(`Closed task ${String(i + 1).padStart(2, "0")}`));
    for (const id of closed) assert.ok(cmd(app.hub, "item.close", { item: id, proof: { kind: "manual", note: "Done before the table" } }).ok);

    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(discussion.id)} } })`);
    await app.until(`!!document.querySelector('.th')`);
    await app.run(ROWS);
    await app.run(COUNT_READS);

    step("twenty closed tasks in one table: one read of the hub for all of them, each chip Done");
    const many = { title: "Closed this week", columns: [{ key: "task", label: "Task" }], rows: closed.map((task) => ({ task })) };
    await app.run(`(() => { const b = ${BOX}; const el = document.createElement('div'); el.id = 'tmany'; b.append(el); window.__tmany = __pillTable.mount(el, ${J(many)}); return true; })()`);
    await app.until(`document.querySelectorAll('#tmany td .ech[data-state=closed]').length === 20`, 20_000).catch(async (e) => {
      throw new Error(`${e.message}: ${await app.run(`document.querySelector('#tmany').innerHTML.slice(0, 3000)`)}`);
    });
    const reads = await app.run(`window.__reads.filter((ids) => ids.some((i) => ${J(closed)}.includes(i)))`);
    assert.equal(reads.length, 1, `one entities.resolve for the whole table: ${J(reads)}`);
    assert.deepEqual([...reads[0]].filter((i) => closed.includes(i)).sort(), [...closed].sort(), "all twenty in it");
    assert.equal(await app.run(`document.querySelector('#tmany td .ech .echt').textContent`), "Closed task 01");
    assert.equal(await app.run(`document.querySelector('#tmany td .ech .echs').textContent`), "Done");
    assert.ok(!RAW_ID.test(await app.run(`document.querySelector('#tmany').textContent`)), "no raw id where a chip stands");
    await app.run(`(window.__tmany(), document.querySelector('#tmany').remove(), true)`);

    step("a cell naming a thread and an entry of the vault: both drawn in place, no word of it lost");
    const vaulted = { columns: [{ key: "note", label: "Note" }], rows: [{ note: `${discussion.id} needs [vault: Build key (BUILD_KEY)](pill-vault://BUILD_KEY) first` }] };
    await app.run(`(() => { const b = ${BOX}; const el = document.createElement('div'); el.id = 'tv'; b.append(el); window.__tv = __pillTable.mount(el, ${J(vaulted)}); return true; })()`);
    await app.until(`!!document.querySelector('#tv td .ech[data-entity="${discussion.id}"]')`, 20_000);
    assert.equal(await app.run(`document.querySelector('#tv td .ech[data-vault="BUILD_KEY"] .echt')?.textContent`), "Build key");
    assert.match(await app.run(`document.querySelector('#tv tbody td').textContent`), /Client address in the dashboard.* needs Build key first$/);
    assert.ok(!(await app.run(`document.querySelector('#tv').textContent`)).includes("pill-vault"), "no link's address in the words");
    await app.run(`(window.__tv(), document.querySelector('#tv').remove(), true)`);

    step("a table naming tasks, threads, a list, mixed words and an unknown id");
    const spec = {
      title: `Work under ${outcome.id}`,
      columns: [
        { key: "task", label: "Task" },
        { key: "with", label: "Threads" },
        { key: "note", label: "Note" },
        { key: "tags", label: "Tags" },
        { key: "n", label: "N" },
      ],
      rows: [
        { task: zeta, with: [discussion.id, NOBODY], note: `Waits on \`${alpha}\` and [the thread](pill-ref://thread/${discussion.id})`, tags: ["ui", "table"], n: 1 },
        { task: alpha, with: [discussion.id], note: "Plain words only", tags: ["docs"], n: 2 },
        { task: mid, with: NOBODY, note: `See ${NOBODY}`, tags: [], n: 3 },
      ],
    };
    await app.run(`(() => { const b = ${BOX}; const el = document.createElement('div'); el.id = 'tt'; b.append(el); window.__tt = __pillTable.mount(el, ${J(spec)}); return true; })()`);
    const chip = (row, col, id) => `document.querySelector('#tt tbody tr:nth-child(${row}) td:nth-child(${col}) .ech[data-entity="${id}"]')`;
    await app.until(`${chip(1, 1, zeta)}?.dataset.state === 'queued' && ${chip(2, 1, alpha)}?.dataset.state === 'queued' && !!${chip(1, 2, discussion.id)} && !!document.querySelector('#tt figcaption .ech[data-entity="${outcome.id}"]')`, 20_000).catch(async (e) => {
      throw new Error(`${e.message}: ${await app.run(`document.querySelector('#tt').innerHTML.slice(0, 4000)`)}`);
    });
    const facts = await app.run(`(() => {
      const row = (n) => document.querySelectorAll('#tt tbody tr')[n - 1];
      const cell = (r, c) => row(r).children[c - 1];
      return {
        title: document.querySelector('#tt figcaption').textContent,
        label: document.querySelector('#tt figure').getAttribute('aria-label'),
        task: cell(1, 1).querySelector('.ech .echt').textContent,
        state: cell(1, 1).querySelector('.ech .echs').textContent,
        list: { group: !!cell(1, 2).querySelector('.vtc'), chips: cell(1, 2).querySelectorAll('.vtc > .vti .ech').length, comma: cell(1, 2).textContent.includes(', '), kind: cell(1, 2).dataset.cell ?? null },
        unknownInList: cell(1, 2).querySelector('.vtc').textContent.includes(${J(NOBODY)}),
        unknownAlone: cell(3, 2).querySelector('.ech') === null && cell(3, 2).textContent === ${J(NOBODY)},
        unknownInWords: cell(3, 3).querySelector('.ech') === null && cell(3, 3).textContent === ${J(`See ${NOBODY}`)},
        mixed: { text: cell(1, 3).textContent, chips: [...cell(1, 3).querySelectorAll('.ech')].map((e) => e.dataset.entity) },
        plainList: cell(1, 4).textContent,
        plainWords: cell(2, 3).textContent,
        number: cell(1, 5).className,
      };
    })()`);
    // The outcome's own title, read from the hub's copy, wherever the id stood.
    assert.equal(facts.title, `Work under ${outcome.title}`, J(facts));
    assert.equal(facts.label, `Work under ${outcome.title}`, "the figure is named by the title as read, never its id");
    assert.equal(facts.task, "Zeta: wire the table chips");
    assert.equal(facts.state, "Queued");
    assert.deepEqual(facts.list, { group: true, chips: 1, comma: false, kind: "chips" }, "a list naming entities wraps as chips");
    assert.ok(facts.unknownInList && facts.unknownAlone && facts.unknownInWords, `an id that names nothing stays as written: ${J(facts)}`);
    assert.deepEqual(facts.mixed.chips, [alpha, discussion.id], "a backticked id and a link of the hub's, in place");
    assert.ok(facts.mixed.text.startsWith("Waits on Alpha: read the table docs") && !RAW_ID.test(facts.mixed.text), facts.mixed.text);
    assert.equal(facts.plainList, "ui, table", "a list of plain words reads as before");
    assert.equal(facts.plainWords, "Plain words only");
    assert.equal(facts.number, "n num");

    step("the thread starts and stops: its chips' ring turns and stops, live, in every cell");
    assert.ok((await app.run(`__patchRow('thread', ${J(discussion.id)}, { state: 'running' })`)) >= 1, "the chips watch the thread");
    await app.until(`[...document.querySelectorAll('#tt .ech[data-entity="${discussion.id}"]')].every((e) => e.dataset.state === 'running' && !!e.querySelector('.run.mv'))`, 10_000);
    assert.ok((await app.run(`document.querySelectorAll('#tt .ech[data-entity="${discussion.id}"]').length`)) >= 3);
    await app.run(`__patchRow('thread', ${J(discussion.id)}, { state: 'warm' })`);
    await app.until(`[...document.querySelectorAll('#tt .ech[data-entity="${discussion.id}"]')].every((e) => !e.querySelector('.run.mv'))`, 10_000);

    step("the task is claimed, then closed: its chip says In progress, then Done, in place");
    assert.ok(cmd(app.hub, "item.claim", { item: zeta, thread: discussion.id, lease: 3_600_000 }).ok);
    await app.until(`${chip(1, 1, zeta)}?.dataset.state === 'in_progress' && !!${chip(1, 1, zeta)}.querySelector('.run.mv')`, 20_000);
    assert.ok(cmd(app.hub, "item.close", { item: zeta, proof: { kind: "manual", note: "Chips in tables" } }).ok);
    await app.until(`${chip(1, 1, zeta)}?.dataset.state === 'closed'`, 20_000).catch(async (e) => {
      throw new Error(`${e.message}: ${await app.run(`document.querySelector('#tt tbody tr').innerHTML`)}`);
    });
    assert.equal(await app.run(`${chip(1, 1, zeta)}.querySelector('.echt').textContent`), "Zeta: wire the table chips", "the title stays once the row has left the copy");
    assert.equal(await app.run(`${chip(1, 1, zeta)}.querySelector('.echs').textContent`), "Done");

    step("sorting the Task column goes by the chips' titles, not their ids");
    const order = `[...document.querySelectorAll('#tt tbody tr td:first-child .echt')].map((e) => e.textContent.split(':')[0])`;
    await app.run(`(document.querySelector('#tt th button').click(), true)`);
    await app.until(`${order}.join() === 'Alpha,Mid,Zeta'`, 5_000).catch(async (e) => { throw new Error(`${e.message}: ${J(await app.run(order))}`); });
    await app.run(`(document.querySelector('#tt th button').click(), true)`);
    await app.until(`${order}.join() === 'Zeta,Mid,Alpha'`, 5_000);
    assert.equal(await app.run(`document.querySelector('#tt th').getAttribute('aria-sort')`), "descending");

    step("nothing clipped: every chip inside its cell, and the box scrolls rather than squeezing");
    const clipped = await app.run(`[...document.querySelectorAll('#tt td .ech')].filter((e) => { const r = e.getBoundingClientRect(), c = e.closest('td').getBoundingClientRect(); return r.left < c.left - 1 || r.right > c.right + 1; }).map((e) => e.dataset.entity)`);
    assert.deepEqual(clipped, []);
    assert.equal(await app.run(`document.querySelector('#tt .vts').hasAttribute('data-scroll-x')`), true);

    step("a pause on a chip shows its card; a press opens it");
    // Wherever the sort left it: the Task column's chip of it, not a row's.
    const alphaChip = `document.querySelector('#tt tbody td:first-child .ech[data-entity="${alpha}"]')`;
    const at = await centre(app, alphaChip);
    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
    await app.until(`(${CARD}?.textContent ?? '').includes('Alpha: read the table docs')`, 8_000);
    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 890 });
    await app.until(`!${CARD}`, 3_000);
    await app.run(`(${alphaChip}.click(), true)`);
    await app.until(`location.hash.includes(${J(`/o/${outcome.id}/i/${alpha}`)})`, 5_000).catch(async (e) => { throw new Error(`${e.message}: ${await app.run(`location.hash`)}`); });

    step("for a finger: each chip's target is 44px tall, and wrapped chips' targets never overlap");
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.until(`matchMedia('(pointer: coarse)').matches`, 3_000);
    const target = await app.run(`(() => { const e = document.querySelector('#tt td .ech'); const r = e.getBoundingClientRect(); const a = getComputedStyle(e, '::after'); return { h: r.height + parseFloat(a.top) * -1 + parseFloat(a.bottom) * -1, hit: document.elementFromPoint(r.x + r.width / 2, r.top - 5)?.closest('.ech') === e }; })()`);
    assert.ok(target.h >= 44, J(target));
    assert.equal(target.hit, true, "a touch just above the chip still lands on it");

    step("on a phone, a cell naming three entities wraps them onto lines whose finger targets never overlap");
    // A phone's narrow pane (`.phn`): the cell's words (three titles) are too wide for one line, so its chips wrap.
    const phone = { columns: [{ key: "w", label: "Waits on" }], rows: [{ w: `${zeta}, ${alpha}, ${mid}` }] };
    await app.run(`(() => { const b = document.createElement('div'); b.id = 'tphone'; b.className = 'th phn'; b.style.cssText = 'position:fixed;top:80px;left:16px;width:390px;max-height:700px;overflow:auto;z-index:6;padding:12px;background:var(--ground)'; document.body.append(b); window.__tphone = __pillTable.mount(b, ${J(phone)}); return true; })()`);
    await app.until(`document.querySelectorAll('#tphone td .ech').length === 3`, 10_000);
    const wrapped = await app.run(`(() => {
      const cell = document.querySelector('#tphone td');
      const chips = [...cell.querySelectorAll('.ech')];
      const boxes = chips.map((e) => { const r = e.getBoundingClientRect(); const a = getComputedStyle(e, '::after'); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, hit: r.height - parseFloat(a.top) - parseFloat(a.bottom) }; });
      const clash = [];
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j];
        const sameLine = Math.abs(a.top - b.top) < 1;
        if (sameLine ? a.right > b.left + 0.5 && b.right > a.left + 0.5 : a.top - 6 < b.bottom + 6 - 0.5 && b.top - 6 < a.bottom + 6 - 0.5) clash.push([i, j]);
      }
      // The chip with another below it: its bottom edge, and the 6px of target under it, are still its own.
      const order = boxes.map((b, i) => i).sort((i, j) => boxes[i].top - boxes[j].top);
      const upper = order.find((i) => boxes.some((b) => b.top > boxes[i].bottom));
      const u = upper === undefined ? null : boxes[upper];
      const at = (y) => (u ? document.elementFromPoint((u.left + u.right) / 2, y)?.closest('.ech') === chips[upper] : null);
      return { kind: cell.dataset.cell ?? null, lines: new Set(boxes.map((b) => Math.round(b.top))).size, hits: boxes.map((b) => b.hit), clash, edge: u && at(u.bottom - 2), below: u && at(u.bottom + 4) };
    })()`);
    assert.equal(wrapped.kind, "chips", J(wrapped));
    assert.ok(wrapped.lines >= 2, `the chips wrap onto more than one line: ${J(wrapped)}`);
    assert.ok(wrapped.hits.every((h) => h >= 44), `every chip's target is 44px tall: ${J(wrapped)}`);
    assert.deepEqual(wrapped.clash, [], `no two chips' targets overlap: ${J(wrapped)}`);
    assert.equal(wrapped.edge, true, `the bottom edge of a chip with one below it is its own: ${J(wrapped)}`);
    assert.equal(wrapped.below, true, `so is the target just under it: ${J(wrapped)}`);
    await app.run(`(window.__tphone(), document.querySelector('#tphone').remove(), true)`);

    await app.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await app.run(`(window.__tt(), true)`);
  } finally {
    await app.close();
  }
});
