// Any call read without knowing its tool (thread/actionUi/parsers/universal.ts): every integration built in, a custom
// plugin's, and any tool server's. What a command was given, less its plumbing and any secret; and what came back in the
// shape it has: JSON in and out of envelopes, tab, comma and space separated rows, Markdown, addresses, words; and an
// answer cut short, which is never counted.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SYNC_FRAMES, loadMany } from "./ts.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGINS = resolve(HERE, "../../../plugins/integrations");
const [R, U, S] = await loadMany(["thread/actionUi/registry", "thread/actionUi/parsers/universal", "thread/actionUi/shows"], SYNC_FRAMES);
const MANIFESTS = readdirSync(PLUGINS, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => ({ id: d.name, ...JSON.parse(readFileSync(join(PLUGINS, d.name, "pill-plugin.json"), "utf8")).runtime }));

const J = JSON.stringify;
const exec = (integration, args, output = "", more = {}) => R.present({ integration, state: "done" }, { input: { kind: "mcp", server: "pill", tool: "integration_exec", input: { integration, args, ...more } }, output });
const tool = (server, name, input, output = "", state = "done") => R.present({ state, integration: server }, { input: { kind: "mcp", server, tool: name, input }, output });
const answer = (output) => exec("aws", ["x", "y"], output).sections[0];

test("every built-in integration's call reads: its program, its words, its flags, its rows; a custom plugin's too", () => {
  assert.ok(MANIFESTS.length >= 249, `${MANIFESTS.length}`);
  const rows = J([{ id: "9c1185a5c5e9fc54612808977ee8f548", name: "One", status: "active" }, { id: "9c1185a5c5e9fc54612808977ee8f549", name: "Two", status: "paused" }]);
  for (const m of [...MANIFESTS, { id: "com.example.desk", mode: "cli", command: "desk" }]) {
    if (m.mode === "cli") {
      const p = exec(m.id, ["records", "list", "--project", "Atlas", "--json", "--token", "abc"], rows);
      assert.equal(p.raw.command, `${m.command} records list --project Atlas --json --token abc`, `${m.id}: Raw is the command as it is run`);
      assert.deepEqual([p.subject.text, p.facts, p.chip], ["records list", [{ k: "Project", v: "Atlas" }], { target: "Atlas", count: "2 records" }], m.id);
      assert.deepEqual([p.sections[0].kind, p.sections[0].cols.map((c) => c.label), p.sections[0].rows], ["table", ["Name", "Status"], [["One", "active"], ["Two", "paused"]]], m.id);
    } else {
      const p = tool(m.id, "list_records", { project: "Atlas" }, rows);
      assert.deepEqual([p.subject.text, p.facts, p.chip, p.sections[0].kind], ["list_records", [{ k: "Project", v: "Atlas" }], { count: "2 records" }, "table"], m.id);
    }
  }
  // The programs named apart from their integration are the manifests' own, no more and no fewer.
  assert.deepEqual(U.PROGRAM, Object.fromEntries(MANIFESTS.filter((m) => m.mode === "cli" && m.command && m.command !== m.id).map((m) => [m.id, m.command])));
});

test("flags: values joined, switches, short ones where their program means that by them, plumbing and secrets left out", () => {
  const facts = (id, args) => exec(id, args).facts.map((f) => (f.k ? `${f.k}=${f.v}` : f.v));
  assert.deepEqual(facts("github", ["pr", "list", "-R", "a/b", "-L", "5", "--search=is:open x", "--draft"]), ["Limit=5", "Search=is:open x", "Draft"]);
  assert.deepEqual(facts("kubectl", ["get", "pods", "-n", "prod", "-o", "wide"]), ["Namespace=prod"]);
  assert.deepEqual(facts("wacli", ["x", "-n", "5"]), ["N=5"], "no other program's namespace");
  assert.deepEqual(facts("aws", ["x", "--max-items", "-5", "--query", "a[]", "--output", "json", "--no-cli-pager"]), ["Max items=-5"]);
  for (const name of ["--token", "--api-key", "--password", "--client-secret", "--access_key", "--auth", "--otp"]) assert.deepEqual(facts("aws", ["x", name, "hunter2"]), [], name);
  assert.deepEqual(facts("aws", ["x", "--max-tokens", "9"]), ["Max tokens=9"], "a count of tokens is none");
  assert.equal(exec("emails", ["folder", "note", "a line\nand another"]).subject.text, "folder note …", "a whole text is no word of its command");
  assert.deepEqual(facts("dev.pill.github", ["pr", "list", "-R", "a/b"]), [], "by its whole id");
});

test("a tool's arguments are values a person reads, however they were wrapped", () => {
  const facts = (input) => tool("desk", "make_ticket", input).facts.map((f) => `${f.k}=${f.v}`);
  assert.deepEqual(facts({ title: "A", labels: ["x", "y"], urgent: true, quiet: false, at: { room: "B", floor: 2 }, none: null, empty: "", apiKey: "sk", n: 0 }), ["Title=A", "Labels=x, y", "Urgent=Yes", "Quiet=No", "At=Room: B, Floor: 2", "N=0"]);
  assert.doesNotMatch(J(tool("desk", "x", { auth: { token: "hunter2" }, deep: [{ password: "hunter2" }] }).sections), /hunter2/);
  const run = (input) => R.present({ state: "done" }, { input: { kind: "mcp", server: "pill", tool: "tool_run", input }, output: "" });
  assert.equal(run({ name: "integration_exec", args: { integration: "cloudflare", args: ["zones", "list"] } }).subject.text, "zones list");
  assert.equal(run({ name: "integration_exec", args: J({ integration: "cloudflare", args: ["zones", "list"] }) }).subject.text, "zones list", "sent as its own JSON");
  assert.equal(R.present({}, { input: { kind: "unknown", name: "call_mcp_tool", input: { ServerName: "linear", ToolName: "list_issues", Arguments: { team: "Core" } } }, output: "" }).subject.text, "list_issues");
  assert.equal(R.present({}, { input: { kind: "unknown", name: "codemode", input: { code: "x()" } }, output: "" }), null, "a script's own call is its source");
});

test("JSON: a list, one in an envelope or two, a tool server's own, a record a line, plain words, one record", () => {
  const rows = [{ name: "a", kind: "x" }, { name: "b", kind: "y" }];
  for (const [what, v] of [["itself", rows], ["result", { success: true, result: rows, errors: [] }], ["one list", { Buckets: rows, Owner: "x" }], ["two deep", { data: { items: rows }, meta: { page: 1 } }], ["a tool server's", { content: [{ type: "text", text: J(rows) }] }], ["its list alone", [{ type: "text", text: J(rows) }]]])
    assert.deepEqual([answer(J(v)).kind, answer(J(v)).rows.length], ["table", 2], what);
  assert.equal(answer(rows.map(J).join("\n")).rows.length, 2, "a record a line");
  assert.deepEqual(answer('["a","b"]').rows, [["a"], ["b"]]);
  assert.deepEqual(answer(J({ name: "a", password: "hunter2", home: "https://a.example/x/" })).rows, [{ k: "Name", v: "a", mono: false }, { k: "Home", v: "a.example/x", mono: true, href: "https://a.example/x/" }]);
  assert.equal(answer(J({ a: [{ b: 1 }], c: [{ d: 1 }] })).kind, "text", "two lists: which it is of cannot be told");
  assert.equal(answer("{}").kind, "text");
  assert.equal(answer('"x"').kind, "text");
});

test("a row leads to its own page, never to an address that is not https, nor an API's", () => {
  const t = answer(J([{ title: "A", url: "https://api.x.example/1", html_url: "https://x.example/1" }, { title: "B", html_url: "javascript:alert(1)" }]));
  assert.deepEqual([t.cols.map((c) => c.key), t.hrefs], [["title"], ["https://x.example/1", ""]]);
  assert.equal(answer(J([{ title: "A", url: "http://x.example" }, { title: "B", url: "http://y.example" }])).hrefs, undefined);
});

test("rows by tabs, by commas and by spaces; prose, logs and ragged lines are words", () => {
  assert.deepEqual(answer("a\t1\nb\t2").rows, [["a", "1"], ["b", "2"]]);
  const csv = answer('name,kind,note\nAtlas,app,"one, two"\nHarbor,site,"say ""hi"""\n');
  assert.deepEqual([csv.cols.map((c) => c.label), csv.rows], [["Name", "Kind", "Note"], [["Atlas", "app", "one, two"], ["Harbor", "site", 'say "hi"']]]);
  const pods = exec("kubectl", ["get", "pods"], "NAME     READY   LAST SEEN\nweb-0    1/1     3 days ago\napi-10   0/1     \n");
  assert.deepEqual([pods.chip.count, pods.sections[0].cols.map((c) => c.label), pods.sections[0].rows], ["2 pods", ["Name", "Ready", "Last seen"], [["web-0", "1/1", "3 days ago"], ["api-10", "0/1", ""]]]);
  for (const words of ["Hello, world\nGood, bye", "a,b\nc", "name,kind\nAtlas", 'a,b\n"x,y', "ERROR  FAILED\nthis line runs right over it", "one\ttwo\nthree", "NAME  NAME\nx     y"]) assert.equal(answer(words).kind, "text", words);
});

test("Markdown is read as it is written; a log with a mark or two is not", () => {
  assert.equal(answer("# Notes\n\n- one\n- two").kind, "words");
  assert.equal(answer("See [the page](https://x.example) for **more**").kind, "words");
  for (const words of ["# a comment\nx = 1", "- one\n- two", "a ** b ** c", "plain words"]) assert.equal(answer(words).kind, "text", words);
  const typed = R.present({ state: "done" }, { input: { kind: "exec", command: "cat a.md" }, output: "# Notes\n\n- one" });
  assert.equal(typed.sections[0].kind, "console", "a command's output is as it printed it");
});

test("an answer cut short is words, and counted by nobody", () => {
  for (const cut of ['[{"name":"a"},{"na', "a\t1\nb\t2\n…", "a\t1\nb\t2\n[40 lines truncated]", "a\t1\n(output truncated)\t2"]) {
    const p = exec("cloudflare", ["zones", "list"], cut);
    assert.deepEqual([p.sections[0].kind, p.chip], ["text", null], cut);
  }
  // Cut at a size with no word of it: a step's 2 KiB, a run's 16 KiB. Whole JSON is whole all the same.
  const rows = (n) => Array.from({ length: n }, (_, i) => `row-${i}\t${"x".repeat(12)}`).join("\n");
  const kept = rows(200).slice(0, R.STEP_BYTES);
  const item = { integration: "cloudflare", state: "done" };
  const detail = (output) => ({ input: { kind: "mcp", server: "pill", tool: "integration_exec", input: { integration: "cloudflare", args: ["zones", "list"] } }, output });
  assert.equal(R.cutTo(kept, R.STEP_BYTES), true);
  assert.equal(R.cutTo("界".repeat(682), R.STEP_BYTES), true, "a character that did not fit left it short of the size");
  assert.equal(R.cutTo(rows(20), R.STEP_BYTES), false);
  assert.deepEqual([R.present(item, detail(kept), true).chip, R.present(item, detail('[{"name":"a"}]'), true).chip], [null, { count: "1 zone" }]);
});

test("hostile and huge answers read in time, as data alone", () => {
  const started = process.cpuUsage().user;
  const many = answer(J(Array.from({ length: 20_000 }, (_, i) => ({ name: `<img src=x onerror=alert(${i})>`, n: i }))));
  assert.equal(many.rows.length, 1000, "a table is made of so many; Raw has them all");
  assert.equal(many.rows[0][0], "<img src=x onerror=alert(0)>", "text, as it came");
  for (const long of ["[".repeat(200_000), "a,".repeat(200_000), "A  ".repeat(100_000) + "\nx", "**a".repeat(100_000), "[a](https://".repeat(50_000), `${"\t".repeat(200_000)}x`, `x${"… ".repeat(100_000)}x`]) assert.ok(answer(`x${long}`) && answer(`${long}x`));
  assert.ok((process.cpuUsage().user - started) / 1e6 < 8, "no pattern runs away");
  assert.equal(R.present({}, { input: { kind: "mcp", server: "x", tool: "__proto__", input: { constructor: "x" } }, output: "" }).subject.text, "__proto__");
  assert.equal(exec("constructor", ["x"]).raw.command, "constructor x");
});

test("nothing here writes markup from an answer", () => {
  const dir = resolve(HERE, "../src/thread/actionUi");
  for (const f of readdirSync(dir, { recursive: true }).filter((f) => /\.tsx?$/.test(f))) {
    const text = readFileSync(join(dir, f), "utf8");
    assert.doesNotMatch(text, /innerHTML|outerHTML|insertAdjacentHTML|dangerouslySet|document\.write/, f);
    for (const [a] of text.matchAll(/<a\b[^>]*>/g)) assert.match(a, /rel="noopener noreferrer"/, `${f}: ${a}`);
  }
});

test("Find opens a step's drawer to its words, and to Raw where only Raw has them", () => {
  const p = exec("cloudflare", ["zones", "list", "--project", "Atlas", "--json"], J(Array.from({ length: 30 }, (_, i) => ({ name: `zone-${i}`, id: "9c1185a5c5e9fc54612808977ee8f548" }))));
  const seen = (q) => S.shows(p, "", false, q);
  assert.deepEqual([seen("atlas"), seen("ZONE-3"), seen("zone-29"), seen("--json"), seen("9c1185a5"), seen("")], [true, true, false, false, false, false]);
  const failed = R.present({ state: "failed" }, { input: { kind: "exec", command: "cargo test" }, output: `${"x\n".repeat(40)}the end`, exit_code: 1 });
  assert.deepEqual([S.shows(failed, "why it failed", true, "why it"), S.shows(failed, "", true, "the end"), S.shows(failed, "", true, "cargo")], [true, true, true]);
});
