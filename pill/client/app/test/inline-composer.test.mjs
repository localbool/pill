// Wave 4: the composer's words with chips in place, written out at their exact position as the wire's tokens
// (`[[pill:ref:…]]`, `[[pill:att:…]]`, `[[pill:file:…]]`); an entity id pasted made a chip (never in code, at most 12,
// only one that resolves, Cmd+Z or Backspace giving the id back); a sent message drawn as written (line breaks,
// indents, lists, inline and fenced code, chips in place); and an agent's words with the entities they name made
// chips, never inside a fenced block. The pure parts first, then the app at desktop width against a real hub.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";
import { openApp, ownThread } from "./browser.mjs";

const E = await load("attach/entityIds");
const M = await load("thread/composerModel");
const U = await load("attach/userText");
const O = await load("attach/refOrder");

const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const THR = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const THR2 = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAW";
const ITM = "itm_01ARZ3NDEKTSV4RRFFQ69G5FAX";
const ATT = "att_01ARZ3NDEKTSV4RRFFQ69G5FAY";
const ent = (id, title = "T") => ({ kind: E.kindOfId(id), id, title });

test("chips are written in place as the wire's tokens, and read back where they stood", () => {
  const value = [
    "Look at ",
    M.refChip("thread", THR, "Payments"),
    " then\n  indented\n- a list ",
    M.attChip(ATT, "shot.png", "image/png"),
    " `code`\n```js\nlet x = 1\n```\n",
    M.fileChip("", "/work/src/a.ts"),
    " end",
  ];
  const s = M.serialize(value);
  assert.equal(s.text, `Look at [[pill:ref:thread:${THR}]] then\n  indented\n- a list [[pill:att:${ATT}:shot.png]] \`code\`\n\`\`\`js\nlet x = 1\n\`\`\`\n[[pill:file::/work/src/a.ts]] end`);
  assert.deepEqual(s.refs, [{ kind: "thread", id: THR }]);
  assert.deepEqual(s.attachments, [ATT]);
  assert.deepEqual(s.files, [{ path: "/work/src/a.ts", name: "a.ts" }], "no node: none named");
  assert.equal(s.pending, false);
  // Exact positions: each token starts where its chip stood among the words.
  assert.equal(s.text.indexOf("[[pill:ref:"), "Look at ".length);
  const back = M.makeCodec((_k, id) => (id === THR ? "Payments" : "")).parse(s.text);
  assert.equal(back.length, value.length);
  for (let i = 0; i < value.length; i++) {
    if (typeof value[i] === "string") assert.equal(back[i], value[i]);
    else assert.deepEqual({ type: back[i].type, value: back[i].value, label: back[i].label }, { type: value[i].type, value: value[i].value, label: value[i].label });
  }
  assert.equal(M.serialize(back).text, s.text, "round trip");
  // A chip twice is carried once; one still uploading is not sent.
  const twice = M.serialize([M.refChip("thread", THR, "A"), " ", M.refChip("thread", THR, "A"), { ...M.attChip("up_1", "x.png"), status: "pending" }]);
  assert.deepEqual(twice.refs, [{ kind: "thread", id: THR }]);
  assert.equal(twice.pending, true);
  assert.ok(!twice.text.includes("up_1"));
  // A name cannot end its token early, nor break its line.
  assert.equal(M.formatChip(M.attChip(ATT, "a]]b\nc.png")), `[[pill:att:${ATT}:a] ]b c.png]]`);
  // Not a token: a kind that does not match its id, a bad attachment id, an empty path.
  for (const bad of [`[[pill:ref:item:${THR}]]`, "[[pill:att:att_bad:x.png]]", "[[pill:file:node:]]", "[[pill:ref:thread:thr_short]]"]) assert.equal(M.tokensIn(bad).length, 0, bad);
  assert.deepEqual(M.carried(`a [[pill:ref:item:${ITM}]] b`).refs, [{ kind: "item", id: ITM }]);
});

test("entity ids are found in one pass, never inside inline code or a fenced block", () => {
  const text = `see ${THR} and \`${THR2}\` and\n\`\`\`\n${ITM}\n\`\`\`\nlast ${ITM}x ${ITM}`;
  assert.deepEqual(E.findIds(text).map((f) => f.id), [THR, ITM]);
  assert.equal(E.findIds(text)[1].start, text.lastIndexOf(ITM));
  // An open fence runs to the end; ~~~ fences too; a longer backtick run needs its own length to close.
  assert.equal(E.findIds(`\`\`\`\n${THR}`).length, 0);
  assert.equal(E.findIds(`~~~\n${THR}\n~~~\n${THR2}`).map((f) => f.id).join(), THR2);
  assert.equal(E.findIds(`\`\` a \` ${THR} \`\``).length, 0);
  // A lone backtick is no code span.
  assert.equal(E.findIds(`it's \` ${THR}`).length, 1);
  // Every prefix of the contract; a word glued on is no id.
  for (const p of E.ID_PREFIXES) assert.equal(E.findIds(`${p}_01ARZ3NDEKTSV4RRFFQ69G5FAV`).length, 1, p);
  assert.equal(E.findIds(`x${THR}`).length, 0);
  assert.equal(E.findIds("usr_01ARZ3NDEKTSV4RRFFQ69G5FAV").length, 0);
  // At most the cap: as many references as one message carries (`REFS_MOST`).
  assert.equal(E.PASTE_CAP, 12);
  const many = Array.from({ length: 30 }, (_, i) => `thr_01ARZ3NDEKTSV4RRFFQ69G${String(i).padStart(2, "0").replace(/./g, (d) => "ABCDEFGHJK"[d])}AA`).join(" ");
  assert.equal(E.findIds(many, { cap: E.PASTE_CAP }).length, 12);
});

test("a paste's resolved ids become chips in place: code, unresolved and the cap left alone", () => {
  const before = ["Hi `", "", ""];
  const pasted = `see ${THR} and ${THR2} \` ${ITM}`;
  const after = [`Hi \`${pasted}`];
  const span = M.changedSpan(before.filter(Boolean), after);
  assert.deepEqual(span, { start: 4, end: 4 + pasted.length });
  // The paste began inside an open backtick: its first ids are code; the one after the closing tick is not.
  assert.deepEqual(M.pastedIds(after, span).map((f) => f.id), [ITM]);
  const plain = [`a ${THR} b ${THR2} c`];
  const all = M.pastedIds(plain, { start: 0, end: plain[0].length });
  assert.equal(all.length, 2);
  // Only what resolved: THR2 stays words.
  const r = M.pasteReplacement(plain, { start: 0, end: plain[0].length }, new Map([[THR, ent(THR, "Payments")]]));
  assert.equal(r.made, 1);
  assert.equal(r.content.length, 3);
  assert.equal(r.content[0], "a ");
  assert.equal(r.content[1].value, THR);
  assert.equal(r.content[1].label, "Payments");
  assert.equal(r.content[2], ` b ${THR2} c`);
  // Outside the span nothing changes, and a chip already there passes through.
  const mixed = [`${THR} `, M.refChip("item", ITM, "Task"), ` x ${THR2}`];
  const span2 = { start: mixed[0].length + 1 + 3, end: mixed[0].length + 1 + 3 + THR2.length };
  const r2 = M.pasteReplacement(mixed, span2, new Map([[THR, ent(THR)], [THR2, ent(THR2, "Other")]]));
  assert.equal(r2.made, 1);
  assert.deepEqual(r2.content.map((c) => (typeof c === "string" ? c : c.value)), [THR2]);
  assert.equal(M.pasteReplacement(plain, { start: 0, end: plain[0].length }, new Map()), null, "nothing resolved, nothing changes");
  // The chip just before the caret, for Backspace.
  assert.equal(M.chipBefore(mixed, mixed[0].length + 1).value, ITM);
  assert.equal(M.chipBefore(mixed, 2), null);
});

test("Enter inside a fenced block still open is a new line; anywhere else it sends", () => {
  assert.equal(M.inOpenFence("```"), true);
  assert.equal(M.inOpenFence("```js\nlet a = 1"), true);
  assert.equal(M.inOpenFence("text\n```\ncode"), true);
  assert.equal(M.inOpenFence("```\ncode\n```"), false);
  assert.equal(M.inOpenFence("```\ncode\n```\nafter"), false);
  assert.equal(M.inOpenFence("`inline`"), false);
  assert.equal(M.inOpenFence("plain words"), false);
  assert.equal(M.inOpenFence("~~~\nx"), true);
  assert.equal(M.inOpenFence("````\na\n```"), true, "a shorter fence does not close a longer one");
});

test("the resolver reads the device's copy first, then the hub once for the rest, and keeps the answers", async () => {
  let t = 0;
  const asked = [];
  const local = new Map([[THR, ent(THR, "Here")]]);
  const r = E.createResolver({
    local: (_k, id) => local.get(id),
    remote: async (ids) => (asked.push(ids), Object.fromEntries(ids.map((id) => [id, id === THR2 ? ent(THR2, "Hub") : null]))),
    now: () => t,
    ttlMs: 1000,
    failTtlMs: 100,
  });
  const got = await r.resolve([THR, THR2, ITM, "nope"]);
  assert.deepEqual([...got.keys()].sort(), [THR, THR2].sort());
  assert.deepEqual(asked, [[THR2, ITM]], "one batch, only the misses");
  assert.equal(r.peek(ITM), null, "known not to resolve");
  await r.resolve([THR2, ITM]);
  assert.equal(asked.length, 1, "kept: no second read");
  // Two at once share one read.
  t = 2000;
  await Promise.all([r.resolve([THR2]), r.resolve([THR2])]);
  assert.equal(asked.length, 2);
  // A failed read holds its ids back briefly, then asks again.
  const f = E.createResolver({ local: () => undefined, remote: async () => { throw new Error("down"); }, now: () => t, failTtlMs: 100 });
  assert.equal((await f.resolve([THR])).size, 0);
  assert.equal(f.reads, 1);
  assert.equal(f.peek(THR), undefined, "a failed read says nothing: not known, never known not to resolve");
  await f.resolve([THR]);
  assert.equal(f.reads, 1, "held back");
  assert.equal(f.peek(THR), undefined, "still not known while held back");
  t += 200;
  await f.resolve([THR]);
  assert.equal(f.reads, 2);
  // A read that fails after the hub said no: the failure says nothing, and what the hub said was dropped with it.
  let down = false;
  const g = E.createResolver({ local: () => undefined, remote: async (ids) => { if (down) throw new Error("down"); return Object.fromEntries(ids.map((id) => [id, null])); }, now: () => t, ttlMs: 1000, failTtlMs: 100 });
  await g.resolve([THR]);
  assert.equal(g.peek(THR), null, "the hub said it does not resolve");
  t += 2000;
  down = true;
  await g.resolve([THR]);
  assert.equal(g.reads, 2);
  assert.equal(g.peek(THR), undefined, "a failed read is never taken as the hub's no");
  // Forgotten: a fresh answer dropped, and a read out before it is neither kept when it comes back nor taken as the
  // newer read; whoever waits on it gets what the newer read says.
  const out = [];
  const h = E.createResolver({ local: () => undefined, remote: (ids) => new Promise((done) => out.push({ ids, done })), now: () => t, ttlMs: 1000, failTtlMs: 100 });
  const first = h.resolve([THR]);
  out[0].done({ [THR]: ent(THR, "Before") });
  await first;
  assert.equal(h.peek(THR)?.title, "Before", "kept, fresh");
  h.forget(THR);
  assert.equal(h.peek(THR), undefined, "forgotten: not known");
  const old = h.resolve([THR]);
  h.forget(THR);
  const newer = h.resolve([THR]);
  assert.equal(h.reads, 3, "asked again, not sharing the read sent before");
  let oldDone = false;
  void old.then(() => (oldDone = true));
  out[1].done({ [THR]: ent(THR, "Stale") });
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.equal(oldDone, false, "the older read's answer is not given: it waits for the newer read");
  assert.equal(h.peek(THR), undefined, "nor kept");
  const shared = h.resolve([THR]);
  assert.equal(h.reads, 3, "the newer read is still the one out: shared");
  out[2].done({ [THR]: ent(THR, "After") });
  assert.equal((await old).get(THR)?.title, "After", "the older read answers with what the newer read said");
  assert.equal((await newer).get(THR)?.title, "After");
  assert.equal((await shared).get(THR)?.title, "After");
  assert.equal(h.peek(THR)?.title, "After", "what the newer read said is kept");
});

test("a creating call's line names what it made", () => {
  // A narrated line (AN-3) names no tool: its tool id says it first, the label only for an older record.
  assert.equal(E.creatingTool('Filed task "Ship it"', "item_file"), "item_file");
  assert.equal(E.creatingTool('Filed task "Ship it"', "mcp__pill__item_file"), "item_file");
  assert.equal(E.creatingTool('Filed task "Ship it"'), null);
  assert.equal(E.creatingTool("Read the board", "board_read"), null);
  assert.equal(E.creatingTool("mcp__pill__item_file"), "item_file");
  assert.equal(E.creatingTool("outcome_create: Ship it"), "outcome_create");
  assert.equal(E.creatingTool("mcp__pill__item_files_list"), null);
  assert.equal(E.creatingTool("Bash: ls"), null);
  const out = J({ output: { kind: "done", row: { id: ITM, outcome: "out_01ARZ3NDEKTSV4RRFFQ69G5FAZ" } } });
  assert.deepEqual(E.createdIds("item_file", out, { outcome: "out_01ARZ3NDEKTSV4RRFFQ69G5FAZ" }).map((f) => f.id), [ITM, "out_01ARZ3NDEKTSV4RRFFQ69G5FAZ"]);
  assert.deepEqual(E.createdIds("thread_create", "", {}), []);
});

test("a sent message is read as written: blocks, inline code, links, tokens and ids", () => {
  const text = `Line one\n  indented\n- item\n\`\`\`ts\nconst a = "${THR}";\n\`\`\`\nafter [Pay](pill-ref://thread/${THR}) ![shot.png](pill-att://${ATT}) [a.ts](pill-file://nod/src%2Fa.ts) \`${THR2}\` \`two words\` ${ITM} [[pill:ref:item:${ITM}]]`;
  const blocks = U.blocksOf(text);
  assert.deepEqual(blocks.map((b) => b.t), ["text", "code", "text"]);
  assert.equal(blocks[0].s, "Line one\n  indented\n- item", "line breaks and indents kept");
  assert.deepEqual(blocks[1], { t: "code", lang: "ts", s: `const a = "${THR}";` });
  const p = U.piecesOf(blocks[2].s).filter((x) => !(x.t === "text" && !x.s.trim()));
  assert.deepEqual(
    p.map((x) => x.t),
    ["text", "ref", "att", "file", "id", "code", "id", "ref"],
  );
  assert.deepEqual(p[1], { t: "ref", kind: "thread", id: THR, label: "Pay" });
  assert.deepEqual(p[2], { t: "att", id: ATT, name: "shot.png", image: true });
  assert.deepEqual(p[3], { t: "file", node: "nod", path: "src/a.ts", name: "a.ts" });
  assert.deepEqual(p[4], { t: "id", kind: "thread", id: THR2, code: true });
  assert.deepEqual(p[5], { t: "code", s: "two words" });
  assert.deepEqual(p[6], { t: "id", kind: "item", id: ITM, code: false });
  // Ids in the fenced block are never read for chips.
  assert.deepEqual(U.idsToResolve(text).sort(), [THR, THR2, ITM].sort());
  assert.ok(!U.idsToResolve("```\n" + THR + "\n```").length);
  // A forged link is words.
  assert.ok(U.piecesOf(`[x](pill-ref://item/${THR})`).every((x) => x.t === "text"));
});

test("the reference picker keeps each row where it first came while it is open", () => {
  const frozen = new Map();
  const first = O.stableOrder([{ id: "a" }, { id: "b" }, { id: "c" }], (r) => r.id, frozen);
  assert.deepEqual(first.map((r) => r.id), ["a", "b", "c"]);
  // c's last message lands: its live order puts it first, the picker keeps it where it was; a new row goes last.
  const next = O.stableOrder([{ id: "c" }, { id: "d" }, { id: "a" }, { id: "b" }], (r) => r.id, frozen);
  assert.deepEqual(next.map((r) => r.id), ["a", "b", "c", "d"]);
});

test("Wave 2's own rendering is read back: decorated labels stripped, escapes undone, kinds checked", () => {
  const OUT = "out_01ARZ3NDEKTSV4RRFFQ69G5FAZ";
  const ATT2 = "att_01ARZ3NDEKTSV4RRFFQ69G5FB0";
  const NODE = "nod_01ARZ3NDEKTSV4RRFFQ69G5FB1";
  // As the hub writes it (proto/src/attach.rs, `chip_words` and its own test's fixture).
  const sent = `First [outcome: "Daily-Driver \\[UX\\] \\(v2\\)" (${OUT})](pill-ref://outcome/${OUT}), then ![shot.heic (${ATT})](pill-att://${ATT}) beside [file: report.pdf (${ATT2})](pill-att://${ATT2}) and [file: my file.rs (/src/my file.rs)](pill-file://${NODE}//src/my%20file.rs) last. [thread: "Say \\"hi\\"" (${THR})](pill-ref://thread/${THR}) [file: a\\(1\\).md (dir/a\\(1\\).md)](pill-file:///dir/a%281%29.md)`;
  const p = U.piecesOf(sent).filter((x) => x.t !== "text");
  assert.deepEqual(p[0], { t: "ref", kind: "outcome", id: OUT, label: "Daily-Driver [UX] (v2)" });
  assert.deepEqual(p[1], { t: "att", id: ATT, name: "shot.heic", image: true });
  assert.deepEqual(p[2], { t: "att", id: ATT2, name: "report.pdf", image: false });
  assert.deepEqual(p[3], { t: "file", node: NODE, path: "/src/my file.rs", name: "my file.rs" });
  assert.deepEqual(p[4], { t: "ref", kind: "thread", id: THR, label: 'Say "hi"' });
  assert.deepEqual(p[5], { t: "file", node: "", path: "dir/a(1).md", name: "a(1).md" });
  // Read on one line, as the Queued strip shows it.
  assert.equal(U.plainOf(sent), 'First Daily-Driver [UX] (v2), then shot.heic beside report.pdf and my file.rs last. Say "hi" a(1).md');
  // A plainly written label reads as it is.
  assert.equal(U.chipLabel("Payments", "ref"), "Payments");
  assert.equal(U.chipLabel('thread: "A: b" (thr_x)', "ref"), "A: b");
});

test("a name or a path may hold ], and a file with no node names none", () => {
  const value = ["see ", M.attChip(ATT, "report[1].pdf", "application/pdf"), " and ", M.fileChip("", "app/[id]/page.tsx"), " ", M.fileChip("nod_1", "/x.ts")];
  const s = M.serialize(value);
  assert.equal(s.text, `see [[pill:att:${ATT}:report[1].pdf]] and [[pill:file::app/[id]/page.tsx]] [[pill:file:nod_1:/x.ts]]`);
  assert.deepEqual(s.files, [{ path: "app/[id]/page.tsx", name: "page.tsx" }, { node: "nod_1", path: "/x.ts", name: "x.ts" }]);
  assert.ok(!("node" in s.files[0]), "an empty node is left out, never sent as \"\"");
  const back = M.makeCodec().parse(s.text);
  assert.equal(back[1].label, "report[1].pdf");
  assert.equal(back[3].data.path, "app/[id]/page.tsx");
  assert.deepEqual(M.carried(s.text).attachments, [ATT]);
  // Read back in a sent message too.
  const pieces = U.piecesOf(s.text).filter((x) => x.t !== "text");
  assert.deepEqual(pieces.map((x) => x.name ?? x.path), ["report[1].pdf", "page.tsx", "x.ts"]);
});

test("ids are resolved in reads of at most 50", async () => {
  const ids = Array.from({ length: 120 }, (_, i) => `thr_${String(i).padStart(26, "0")}`);
  const batches = [];
  const got = await E.inBatches(ids, 50, async (b) => (batches.push(b.length), Object.fromEntries(b.map((id) => [id, id]))));
  assert.deepEqual(batches, [50, 50, 20]);
  assert.equal(Object.keys(got).length, 120);
});

test("dictated words are spaced from what is around them, never glued", () => {
  assert.equal(M.spacedAt("Please check", null, "the logs"), " the logs");
  assert.equal(M.spacedAt("Please check ", null, "the logs"), "the logs");
  assert.equal(M.spacedAt("abcd", { start: 2, end: 2 }, "X"), " X ");
  assert.equal(M.spacedAt("ab cd", { start: 2, end: 2 }, "X"), " X");
  assert.equal(M.spacedAt("", null, "Hello"), "Hello");
});

test("finding code stays fast in a paragraph of many backtick runs", () => {
  const text = "a `` b ` c ``` d ".repeat(20000);
  const t0 = performance.now();
  E.codeSpans(text);
  E.findIds(text);
  assert.ok(performance.now() - t0 < 1500, `took ${Math.round(performance.now() - t0)}ms`);
});

// ---------------------------------------------------------------------------------------------------------- the app

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const spy = `(() => { const p = __pill.the(); if (p.__spy) return true; const o = p.send.bind(p); p.__spy = true; window.__sent = []; p.send = (n, a, x) => { window.__sent.push([n, a]); return o(n, a, x); }; return true; })()`;
const caretEnd = `(() => { const t = document.querySelector('.th #msg'); t.focus(); const r = document.createRange(); r.selectNodeContents(t); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; })()`;
const setMsg = (v) => `(() => { const t = document.querySelector('.th #msg'); t.value = ${J(v)}; t.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`;
const msg = `document.querySelector('.th #msg').value`;

async function key(app, key, modifiers = 0) {
  const code = { Enter: 13, Backspace: 8, Tab: 9, z: 90 }[key] ?? 0;
  const c = key.length === 1 ? `Key${key.toUpperCase()}` : key;
  await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code: c, modifiers, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: c, modifiers, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
}

test("the composer holds chips in place, sends their tokens where they stand, and a sent message reads as written", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    const threads = rows(app.hub, "thread").filter((t) => !t.origin?.hidden && t.state !== "archived" && !t.parent);
    assert.ok(threads.length >= 2, "two threads seeded");
    const home = await ownThread(app, "Chips in the composer");
    // A thread the device holds a row of, other than this one: a chip resolves from the device's copy, no hub read.
    const other = await app.until(`(${J(threads.map((t) => t.id))}).find((id) => id !== ${J(home.id)} && __pill.the().row('thread', id)) ?? false`);
    assert.ok(other, "another thread on the device");
    await app.run(spy);

    step("the field is the token input's editor, a text box");
    assert.deepEqual(await app.run(`(() => { const t = document.querySelector('.th #msg'); return { role: t.getAttribute('role'), editable: t.isContentEditable, slot: t.dataset.slot }; })()`), { role: "textbox", editable: true, slot: "token-input-editor" });

    step("a token in the words is a chip in place, read back exactly");
    const withRef = `See [[pill:ref:thread:${other}]] now`;
    await app.run(setMsg(withRef));
    await app.until(`document.querySelectorAll('.th #msg .ich[data-token-type=ref]').length === 1`);
    assert.equal(await app.run(msg), withRef);
    assert.ok(!(await app.run(`document.querySelector('.th #msg').textContent`)).includes("thr_"), "no id on screen");

    step("Enter inside a fenced block left open is a new line, not a send");
    await app.run(setMsg("```js\nlet a = 1"));
    await app.run(caretEnd);
    await app.run(`window.__sent.length = 0`);
    await key(app, "Enter");
    await app.until(`${msg}.startsWith('\`\`\`js\\nlet a = 1\\n')`).catch(async (e) => { throw new Error(`${e.message}: ${J(await app.run(msg))}`); });
    assert.equal(await app.run(`window.__sent.filter(([n]) => n.startsWith('thread.s')).length`), 0);

    step("a pasted id becomes a chip; Cmd+Z gives the id back; one in backticks stays words");
    await app.run(setMsg(""));
    await app.run(caretEnd);
    const paste = (text) => `(() => { const t = document.querySelector('.th #msg'); const d = new DataTransfer(); d.setData('text/plain', ${J(text)}); t.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); return true; })()`;
    await app.run(paste(`see ${other} and \`${other}\` ok`));
    await app.until(`document.querySelectorAll('.th #msg .ich[data-token-type=ref]').length === 1`).catch(async (e) => { throw new Error(`${e.message}: ${J(await app.run(msg))}`); });
    assert.equal(await app.run(msg), `see [[pill:ref:thread:${other}]] and \`${other}\` ok`);
    const mod = (await app.run(`/Mac/.test(navigator.platform)`)) ? 4 : 2;
    await key(app, "z", mod);
    await app.until(`${msg} === ${J(`see ${other} and \`${other}\` ok`)}`).catch(async (e) => { throw new Error(`${e.message}: ${J(await app.run(msg))}`); });

    step("Backspace right after a pasted chip gives its id back as words");
    await app.run(setMsg("id: "));
    await app.run(caretEnd);
    await app.run(paste(other));
    await app.until(`document.querySelectorAll('.th #msg .ich[data-token-type=ref][data-pasted]').length === 1`).catch(async (e) => { throw new Error(`${e.message}: ${await app.run(`document.querySelector('.th #msg').innerHTML`)}`); });
    // The caret where a person's is once the paste is made: right after the chip.
    await app.run(`(() => { const t = document.querySelector('.th #msg'); t.focus(); const h = t.querySelector('[data-slot=token-input-host]'); const r = document.createRange(); r.setStartAfter(h); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; })()`);
    await new Promise((r) => setTimeout(r, 100));
    await key(app, "Backspace");
    // (The editor keeps the space it put after a chip at the end.)
    await app.until(`${msg}.trimEnd() === ${J(`id: ${other}`)}`).catch(async (e) => { throw new Error(`${e.message}: ${J(await app.run(msg))}`); });

    step("sent: the token goes at its exact place, the reference beside it");
    const words = `Line one\n  indented\n- item\n\`code\` and [[pill:ref:thread:${other}]] here\n\`\`\`\nfenced ${other}\n\`\`\``;
    await app.run(setMsg(words));
    await app.run(`window.__sent.length = 0`);
    await app.run(`document.querySelector('.th .comp .snd').click()`);
    const sent = await app.until(`window.__sent.find(([n]) => n === 'thread.send_attached') ?? false`);
    assert.equal(sent[1].text, words);
    assert.deepEqual(sent[1].refs, [{ kind: "thread", id: other }]);
    assert.equal(await app.run(msg), "", "sent, the field is empty");

    step("the sent message keeps its line breaks, indent, list, code and chip; the fenced id is no chip");
    const me = `[...document.querySelectorAll('.th .me')].find((m) => m.textContent.includes('indented'))`;
    await app.until(`!!(${me}) && !!(${me}).querySelector('.ech[data-entity=${J(other).slice(1, -1)}]')`, 20_000).catch(async (e) => { throw new Error(`${e.message}: ${await app.run(`(${me})?.innerHTML ?? 'none'`)}`); });
    // Read once the transcript's copy has settled (the list draws it anew as it lands).
    const drawn = await app.until(`(() => { const m = ${me}; const p = m?.querySelector('.utx'); if (!p || !m.querySelector('.ech')) return false; return { text: p.textContent, ws: getComputedStyle(p).whiteSpace, code: [...m.querySelectorAll('.utx code')].map((c) => c.textContent), chips: m.querySelectorAll('.ech').length, pre: m.querySelector('.utc pre')?.textContent ?? '', preChips: m.querySelectorAll('.utc .ech').length, listed: m.querySelectorAll('.acs.sent .acb').length }; })()`);
    assert.ok(drawn.text.startsWith("Line one\n  indented\n- item\n"), J(drawn));
    assert.equal(drawn.ws, "pre-wrap");
    assert.deepEqual(drawn.code, ["code"]);
    assert.equal(drawn.chips, 1, J(drawn));
    assert.ok(drawn.pre.includes(`fenced ${other}`), J(drawn));
    assert.equal(drawn.preChips, 0);
    assert.equal(drawn.listed, 0, "the reference is not listed again under the words");

    step("an agent's words: a link, a bare id and a backticked id are chips; a fenced block and an unknown id are not");
    const unknown = "thr_01ARZ3NDEKTSV4RRFFQ69G5FA9";
    await app.run(`(() => { const el = document.createElement('div'); el.className = 'th'; el.id = 'wtest'; document.body.append(el); window.__w = __pillWords.mount(el, { text: ${J(`Bare ${other} and \`${other}\` and [Linked](pill-ref://thread/${other}) and ${unknown}.\n\n\`\`\`\n${other}\n\`\`\``)} }); return true; })()`);
    await app.until(`document.querySelectorAll('#wtest .ech[data-entity]').length === 3`, 20_000).catch(async (e) => { throw new Error(`${e.message}: ${await app.run(`document.querySelector('#wtest').innerHTML`)}`); });
    const w = await app.run(`(() => { const r = document.querySelector('#wtest'); return { pre: r.querySelector('pre')?.textContent ?? '', inPre: r.querySelectorAll('pre .ech').length, text: r.textContent, link: r.querySelector('a.ech')?.getAttribute('href') ?? '' }; })()`);
    assert.ok(w.pre.includes(other) && w.inPre === 0, J(w));
    assert.ok(w.text.includes(unknown), "an id that does not resolve stays as written");
    assert.equal(w.link, `#pill-ref:thread/${other}`, "drawn from the link's in-app form");
    step("a press on a chip opens what it names");
    await app.run(`document.querySelector('#wtest button.ech').click()`);
    await app.until(`location.hash.includes(${J(other)})`);
    await app.run(`(window.__w.stop(), document.querySelector('#wtest').remove(), true)`);
  } finally {
    await app.close();
  }
});

test("the composer's keys, picks, pastes and uploads; Send's ready state and no focus ring; no chips in a streaming tail", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    const threads = rows(app.hub, "thread").filter((t) => !t.origin?.hidden && t.state !== "archived" && !t.parent);
    const home = await ownThread(app, "The composer's keys");
    const other = await app.until(`(${J(threads.map((t) => t.id))}).find((id) => id !== ${J(home.id)} && __pill.the().row('thread', id)) ?? false`);
    await app.run(spy);
    const mod = (await app.run(`/Mac/.test(navigator.platform)`)) ? 4 : 2;
    const sends = (name) => `window.__sent.filter(([n]) => n === ${J(name)}).length`;

    step("Send fills once there are words; the box draws no ring round it, even for a keyboard's focus");
    const snd = `getComputedStyle(document.querySelector('.th .comp .snd')).backgroundColor`;
    await app.run(setMsg(""));
    const empty = await app.run(snd);
    await app.run(setMsg("Words"));
    await app.until(`${snd} !== ${J(empty)}`).catch(async (e) => { throw new Error(`${e.message}: ${await app.run(snd)}`); });
    await app.run(`(document.documentElement.dataset.kbd = '', document.querySelector('.th #msg').focus(), true)`);
    const box = await app.run(`(() => { const f = document.querySelector('.th form.comp'), s = getComputedStyle(f), w = getComputedStyle(f.closest('.cmp') ?? f); return { style: s.outlineStyle, width: s.outlineWidth, wrap: w.outlineStyle, wrapW: w.outlineWidth }; })()`);
    assert.ok((box.style === "none" || box.width === "0px") && (box.wrap === "none" || box.wrapW === "0px"), `no ring round the composer: ${J(box)}`);

    step("the field's selection and a selected chip are in the words colour, never the signal orange; a focused chip draws no ring");
    // A real Tab first, so the chip's focus below is a keyboard's (:focus-visible), where a ring would be drawn.
    await key(app, "Tab");
    const tints = await app.run(`(() => {
      const t = document.querySelector('.th #msg');
      const rule = (sel) => [...document.styleSheets].flatMap((s) => { try { return [...s.cssRules]; } catch { return []; } }).find((r) => typeof r.selectorText === 'string' && sel(r.selectorText));
      // A selected chip still uploading: its mark, words and spinner over the 22% fill.
      const w = document.createElement('div'); w.className = 'rte'; const c = document.createElement('span'); c.className = 'ich'; c.setAttribute('data-selected', ''); c.setAttribute('data-pending', '');
      c.innerHTML = '<svg class="ic s"></svg><span class="icht">plan.md</span><span class="icsp"></span>'; w.append(c); t.parentElement.append(w);
      const cs = getComputedStyle(c);
      const chip = cs.backgroundColor, words = cs.color, mark = getComputedStyle(c.querySelector('.ic.s')).color, spin = getComputedStyle(c.querySelector('.icsp')).borderTopColor; w.remove();
      const p = document.createElement('span'); p.setAttribute('style', 'background:color-mix(in srgb,var(--text) 22%,var(--control));color:var(--text)'); t.parentElement.append(p);
      const chipWant = getComputedStyle(p).backgroundColor, text = getComputedStyle(p).color; p.remove();
      // A chip the keyboard is on: focused, it draws no ring (no-focus-outline.css), whatever inline-composer.css says.
      const e = document.createElement('button'); e.type = 'button'; e.className = 'ech'; e.textContent = 'plan.md'; t.parentElement.append(e); e.focus();
      const ring = [document.activeElement === e, e.matches(':focus-visible'), getComputedStyle(e).outlineStyle]; e.remove();
      return { chip, chipWant, words, mark, spin, text, sel: rule((x) => x.startsWith('.comp .rte::selection'))?.cssText ?? null,
        ring };
    })()`);
    assert.equal(tints.chip, tints.chipWant, `a selected chip: ${J(tints)}`);
    assert.ok(!['rgba(0, 0, 0, 0)', 'transparent'].includes(tints.chip), `a selected chip is filled: ${J(tints)}`);
    assert.deepEqual([tints.words, tints.mark, tints.spin], [tints.text, tints.text, tints.text], `a selected, pending chip's words, mark and spinner in the words colour: ${J(tints)}`);
    assert.ok(/background: color-mix\(in srgb, ?var\(--text\) 22%, ?transparent\)/.test(tints.sel ?? ""), `the field's selection: ${J(tints)}`);
    assert.deepEqual(tints.ring, [true, true, "none"], `a chip focused by the keyboard (:focus-visible) draws no ring: ${J(tints)}`);
    assert.ok(!/pd-signal|255, 64, 25/.test(J(tints)), `no signal orange: ${J(tints)}`);

    step("Ctrl/Cmd+Enter sends, even from inside an open fence");
    await app.run(setMsg("```js\nlet a = 1"));
    await app.run(caretEnd);
    await app.run(`window.__sent.length = 0`);
    await key(app, "Enter", mod);
    await app.until(`${sends("thread.send")} + ${sends("thread.steer")} === 1`).catch(async (e) => { throw new Error(`${e.message}: ${J(await app.run(`window.__sent.map(([n]) => n)`))}`); });

    step("after Send, an undo never gives the sent words back");
    await app.until(`${msg} === ''`);
    await app.run(`document.querySelector('.th #msg').focus()`);
    await key(app, "z", mod);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await app.run(msg), "", "the sent words stay sent");
    await key(app, "z", mod);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await app.run(msg), "", "a second undo brings back no part of them either");
    // New words are the member's to undo.
    await app.send("Input.insertText", { text: "fresh" });
    await app.until(`${msg} === 'fresh'`);
    await new Promise((r) => setTimeout(r, 900));
    await key(app, "z", mod);
    await app.until(`${msg} === ''`).catch(async (e) => { throw new Error(`${e.message}: ${J(await app.run(msg))}`); });
    await key(app, "z", mod);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await app.run(msg), "", "and no further than the send");
    // Redone (Cmd/Ctrl+Shift+Z), the new words are the member's to undo again; then the floor holds once more.
    await key(app, "z", mod | 8);
    await app.until(`${msg} === 'fresh'`).catch(async (e) => { throw new Error(`${e.message}: ${J(await app.run(msg))}`); });
    await new Promise((r) => setTimeout(r, 300));
    await key(app, "z", mod);
    await app.until(`${msg} === ''`).catch(async (e) => { throw new Error(`${e.message}: ${J(await app.run(msg))}`); });
    await key(app, "z", mod);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await app.run(msg), "", "still no further than the send");

    step("dictated words land where the caret stood, and typing goes on after them");
    const dictate = (words) => `(() => { const t = document.querySelector('.th #msg'); t.__api.insertText(${J(words)}); t.__api.focus(true); return true; })()`;
    const caretAfter = (needle) => `(() => { const t = document.querySelector('.th #msg'); t.focus(); const w = document.createTreeWalker(t, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode()) && !n.data.includes(${J(needle)})); const r = document.createRange(); r.setStart(n, n.data.indexOf(${J(needle)}) + ${needle.length}); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; })()`;
    await app.run(setMsg("Please check"));
    await app.run(caretEnd);
    await new Promise((r) => setTimeout(r, 150));
    // The mic button takes the focus while it listens.
    await app.run(`(document.activeElement.blur(), true)`);
    await app.run(dictate("the logs"));
    await app.send("Input.insertText", { text: " now" });
    await app.until(`${msg} === 'Please check the logs now'`).catch(async (e) => { throw new Error(`${e.message}: ${J(await app.run(msg))}`); });
    await app.run(setMsg("aaa bbb"));
    await app.run(caretAfter("aaa"));
    await new Promise((r) => setTimeout(r, 150));
    await app.run(`(document.activeElement.blur(), true)`);
    await app.run(dictate("X"));
    await app.send("Input.insertText", { text: "Y" });
    await app.until(`${msg} === 'aaa XY bbb'`).catch(async (e) => { throw new Error(`${e.message}: ${J(await app.run(msg))}`); });

    step("a reference dragged onto the composer lands where the caret stood, spaced from the words");
    await app.run(setMsg("aaa bbb"));
    await app.run(`(() => { const t = document.querySelector('.th #msg'); t.focus(); const w = document.createTreeWalker(t, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode()) && !n.data.includes('aaa')); const r = document.createRange(); r.setStart(n, n.data.indexOf('aaa') + 3); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; })()`);
    await new Promise((r) => setTimeout(r, 150));
    // Dropped on the box, off the words (its tools' row): at the caret where it last stood, as a pick from Attach was.
    const dragged = J(J({ kind: "thread", id: other, title: "Another thread" }));
    await app.run(`(() => { const to = document.querySelector('.th form.comp .comp-t'); const d = new DataTransfer(); d.setData('application/x-pill-ref', ${dragged}); d.setData('text/plain', 'Another thread'); for (const type of ['dragenter', 'dragover', 'drop']) to.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: d })); return true; })()`);
    await app.until(`/^aaa \\[\\[pill:ref:[a-z_]+:[a-z]+_[0-9A-Z]{26}\\]\\] bbb$/.test(${msg})`).catch(async (e) => { throw new Error(`${e.message}: ${J(await app.run(msg))}`); });

    step("cells pasted from a spreadsheet (words with a picture of them) paste as words, never an upload");
    await app.run(setMsg(""));
    await app.run(caretEnd);
    await app.run(`window.__sent.length = 0`);
    await app.run(`(() => { const t = document.querySelector('.th #msg'); const d = new DataTransfer(); d.setData('text/plain', 'Q1\\t120'); d.items.add(new File([new Uint8Array([137, 80, 78, 71])], 'image.png', { type: 'image/png' })); t.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); return true; })()`);
    await app.until(`${msg}.includes('Q1')`);
    assert.equal(await app.run(sends("attachment.upload")), 0, "no upload");

    step("a file copied in Finder (its name as the words) is still uploaded");
    await app.run(setMsg(""));
    await app.run(caretEnd);
    await app.run(`window.__sent.length = 0`);
    await app.run(`(() => { const t = document.querySelector('.th #msg'); const d = new DataTransfer(); d.setData('text/plain', 'report.pdf'); d.items.add(new File([new Uint8Array([37, 80, 68, 70])], 'report.pdf', { type: 'application/pdf' })); t.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); return true; })()`);
    const finder = await app.until(`window.__sent.find(([n]) => n === 'attachment.upload') ?? false`);
    assert.equal(finder[1].name, "report.pdf");
    assert.ok(!(await app.run(msg)).startsWith("report.pdf"), "the name is not pasted as words");
    await app.until(`!document.querySelector('.th #msg .ich[data-pending]')`, 15_000);

    step("a picture pasted alone is uploaded into the words; refused, its chip goes and why is said");
    await app.run(`window.__sent.length = 0`);
    await app.run(setMsg("pic "));
    await app.run(caretEnd);
    await app.run(`(() => { const t = document.querySelector('.th #msg'); const d = new DataTransfer(); d.items.add(new File([new Uint8Array([137, 80, 78, 71])], 'shot.png', { type: 'image/png' })); t.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); return true; })()`);
    const up = await app.until(`window.__sent.find(([n]) => n === 'attachment.upload') ?? false`);
    assert.equal(up[1].name, "shot.png");
    assert.equal(up[1].mime, "image/png");
    // Base64, or the bytes themselves on a line that takes them (`binary_bytes`).
    assert.ok(typeof up[1].data === "string" || (!!up[1].data && typeof up[1].data === "object"), typeof up[1].data);
    // A hub that keeps the file gives it a chip; one that refuses takes the chip off and says why.
    await app.until(`!document.querySelector('.th #msg .ich[data-pending]')`, 15_000);
    const settled = await app.run(`({ att: document.querySelectorAll('.th #msg .ich[data-token-type=att]').length, why: document.querySelector('.th .comp .why')?.textContent ?? '' })`);
    assert.ok(settled.att === 1 || settled.why.length > 0, J(settled));

    step("a picture pasted outside the words (on the thread, nothing focused) goes into the composer; in a field, it does not");
    await app.run(`window.__sent.length = 0`);
    await app.run(`(document.activeElement?.blur?.(), true)`);
    await app.run(`(() => { const t = document.querySelector('.th'); const d = new DataTransfer(); d.setData('text/plain', 'https://example.com/stray.png'); d.items.add(new File([new Uint8Array([137, 80, 78, 71])], 'image.png', { type: 'image/png' })); t.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); return true; })()`);
    const stray = await app.until(`window.__sent.find(([n]) => n === 'attachment.upload') ?? false`);
    assert.equal(stray[1].name, "image.png");
    assert.equal(stray[1].mime, "image/png");
    await app.until(`!document.querySelector('.th #msg .ich[data-pending]')`, 15_000);
    await app.run(`window.__sent.length = 0`);
    await app.run(`(() => { const i = document.createElement('input'); i.id = 'strayfield'; document.querySelector('.th').append(i); const d = new DataTransfer(); d.items.add(new File([new Uint8Array([137, 80, 78, 71])], 'image.png', { type: 'image/png' })); i.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); i.remove(); return true; })()`);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await app.run(sends("attachment.upload")), 0, "a paste into another field is that field's");
    await app.run(`(() => { const m = document.createElement('div'); m.setAttribute('role', 'menu'); m.tabIndex = -1; const i = document.createElement('div'); i.setAttribute('role', 'menuitem'); m.append(i); document.querySelector('.th').append(m); const d = new DataTransfer(); d.items.add(new File([new Uint8Array([137, 80, 78, 71])], 'image.png', { type: 'image/png' })); i.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); m.remove(); return true; })()`);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await app.run(sends("attachment.upload")), 0, "a paste in an open menu is the menu's");

    step("a large file shows how far it is on its chip; taken off mid-upload, no more pieces go and nothing is said");
    await app.run(setMsg(""));
    await app.run(caretEnd);
    // The hub's answers to pieces, made here: the first is answered (so how far it is shows), every later one held until
    // let go (`__gate.release()`), so the chip is still uploading however long the typing beside it takes. A piece held
    // is answered `done`, as the hub does.
    await app.run(`(() => { const p = __pill.the(); const o = p.send; p.__beforeFake = o; window.__pieces = []; const g = (window.__gate = { free: 1, held: [], release() { this.free = Infinity; this.held.splice(0).forEach((go) => go()); } }); p.send = (n, a, x) => { if (n === 'attachment.upload' && a.upload_id) { window.__pieces.push({ offset: a.offset, done: a.done }); const out = a.done ? { ok: true, output: { id: 'att_fake', name: 'film.mov', mime: 'video/quicktime' } } : { ok: true, output: { kind: 'done' } }; return { answer: new Promise((r) => { const go = () => setTimeout(() => r(out), 50); if (g.free > 0) (g.free--, go()); else g.held.push(go); }) }; } return o(n, a, x); }; return true; })()`);
    await app.run(`(() => { const t = document.querySelector('.th #msg'); const d = new DataTransfer(); d.items.add(new File([new Uint8Array(20 * 1024 * 1024)], 'film.mov', { type: 'video/quicktime' })); t.dispatchEvent(new DragEvent('dragover', { dataTransfer: d, bubbles: true, cancelable: true })); t.dispatchEvent(new DragEvent('drop', { dataTransfer: d, bubbles: true, cancelable: true })); return true; })()`);
    const pct = await app.until(`(() => { const c = document.querySelector('.th #msg .ich[data-pending] .icpc'); return c && /^[1-9]\\d?%$/.test(c.textContent.trim()) ? c.textContent.trim() : false; })()`, 15_000);
    assert.match(pct, /^\d+%$/);
    // The spinner is drawn only; the upload is said from outside the field (no live region in it).
    assert.equal(await app.run(`document.querySelector('.th #msg .ich[data-pending] .icsp')?.getAttribute('aria-hidden')`), "true");
    assert.equal(await app.run(`document.querySelectorAll('.th #msg :is([aria-live]:not([aria-live=off]), [role=status], [role=alert], [role=log], output)').length`), 0, "no live region in the field");
    // Said once, by ui-sdk as the chip goes in (its region on the page's body), never by the app's announcer as well.
    await app.until(`/Inserted attachment, uploading film\\.mov/.test(document.querySelector('[data-ui-sdk-announcer=""]')?.textContent ?? '')`, 5_000).catch(async () => assert.fail(`ui-sdk says the upload: ${J(await app.run(`document.querySelector('[data-ui-sdk-announcer=""]')?.textContent ?? null`))}`));
    assert.doesNotMatch(await app.run(`document.querySelector('[data-announcer=polite]')?.textContent ?? ''`), /Uploading/, "not said twice");
    // While it uploads, the chip's own description says so (read by a reader moving through the field; no live region).
    const described = `(() => { const c = document.querySelector('.th #msg .ich[data-pending]'); const l = c && [...document.querySelectorAll('.th #msg [data-slot=token-input-token-label]')].find((e) => e.parentElement.contains(c)); return l ? l.textContent.trim() : null; })()`;
    assert.equal(await app.run(described), "attachment, uploading");
    // Typing while it uploads says nothing again: "Uploading" is said once per chip, however often the field changes.
    await app.run(`(() => { window.__saidAgain = []; window.__saidWatch = new MutationObserver((ms) => { for (const m of ms) window.__saidAgain.push(m.target.textContent ?? ''); }); for (const r of document.querySelectorAll('[data-announcer=polite], [data-ui-sdk-announcer]')) window.__saidWatch.observe(r, { childList: true, characterData: true, subtree: true }); return true; })()`);
    await app.run(caretEnd);
    for (const ch of ["a", "b", "c"]) await app.send("Input.insertText", { text: ch });
    await new Promise((r) => setTimeout(r, 600));
    assert.ok(await app.run(`!!document.querySelector('.th #msg .ich[data-pending]')`), "still uploading while typed beside");
    assert.ok((await app.run(`document.querySelector('.th #msg').textContent`)).includes("abc"), "the typing reached the field");
    assert.deepEqual(await app.run(`(window.__saidWatch.disconnect(), window.__saidAgain.filter((t) => /[Uu]ploading/.test(t)))`), [], "not said again while typing");
    await app.run(`(document.querySelector('.th #msg .ich[data-pending] [aria-label^="Remove"]').click(), true)`);
    const at = await app.run(`window.__pieces.length`);
    await app.run(`(window.__gate.release(), true)`);
    await new Promise((r) => setTimeout(r, 2000));
    const after = await app.run(`({ pieces: window.__pieces.length, chips: document.querySelectorAll('.th #msg .ich[data-token-type=att]').length, why: document.querySelector('.th .comp .why')?.textContent ?? '' })`);
    assert.ok(after.pieces <= at + 1, `at most the piece already on its way: ${J({ at, ...after })}`);
    assert.ok(after.pieces < 5, "never all five");
    assert.equal(after.chips, 0);
    assert.ok(!/film\.mov|Stopped/.test(after.why), `nothing said for an upload taken off: ${J(after.why)}`);
    await app.run(`(() => { const p = __pill.the(); p.send = p.__beforeFake; return true; })()`);

    step("words still streaming: no chip in the live tail; once done, the id is a chip");
    await app.run(`(() => { const el = document.createElement('div'); el.className = 'th'; el.id = 'wlive'; document.body.append(el); window.__wl = __pillWords.mount(el, { text: ${J(`Working on ${other} now`)}, live: true }); return true; })()`);
    await new Promise((r) => setTimeout(r, 800));
    assert.equal(await app.run(`document.querySelectorAll('#wlive .ech').length`), 0, "the live tail is the renderer's");
    await app.run(`(window.__wl.set({ text: ${J(`Working on ${other} now.`)}, live: false }), true)`);
    await app.until(`document.querySelectorAll('#wlive .ech[data-entity]').length === 1`, 15_000);
    await app.run(`(window.__wl.stop(), document.querySelector('#wlive').remove(), true)`);
  } finally {
    await app.close();
  }
});
