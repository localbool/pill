// Every openApp (browser.mjs) a test file calls takes a `signal`. node:test runs no `finally` of a test it timed out: with
// no signal the app's hub, node and Chrome stay up, hold the file's process open and load every test after it.
//
// In a test: the test's own, `signal: t.signal`; a helper takes `t` from its caller. An app shared from `before`: the file's
// own AbortController, aborted by `after`. Never the hook's or the suite's `t.signal`: node:test aborts neither, not even as
// it times one out (browser-launch-cleanup.test.mjs runs such a file).
//
//   node --test test/open-app-signal.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const here = dirname(fileURLToPath(import.meta.url));
const LAUNCHERS = new Set(["openApp", "openAppWithRoom"]);
/** What runs a callback whose context's `signal` is never aborted. */
const INERT = new Set(["before", "beforeEach", "after", "afterEach", "describe", "suite"]);

/**
 * The openApp calls of a file's source, and what is wrong with each that has no signal to stop it: `{ calls, faults, from }`,
 * `from` the modules beside it that it imports. `exported`: only the calls inside what the file exports. `also`: more
 * launchers, by the names they are imported by.
 */
function scan(name, source, { exported = false, also = new Set() } = {}) {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  // What the file calls them: `import { openApp as openDemo }`, `const { openApp: open } = await import(…)`.
  const local = new Set(LAUNCHERS);
  const from = new Set();
  const names = (n) => {
    if (ts.isStringLiteral(n) && /^\.\/[\w.-]+\.mjs$/.test(n.text) && (ts.isImportDeclaration(n.parent) || (ts.isCallExpression(n.parent) && n.parent.expression.kind === ts.SyntaxKind.ImportKeyword))) from.add(n.text.slice(2));
    if ((ts.isImportSpecifier(n) || ts.isBindingElement(n)) && ts.isIdentifier(n.name)) {
      const its = (n.propertyName ?? n.name).text;
      if (LAUNCHERS.has(its) || also.has(its)) local.add(n.name.text);
    }
    ts.forEachChild(n, names);
  };
  names(file);
  const faults = [];
  let calls = 0;
  const fault = (n, why) => faults.push(`${name}:${file.getLineAndCharacterOfPosition(n.getStart()).line + 1} ${why}`);
  /** The hook or suite whose own context `id` is, if it is one's. */
  const inert = (id) => {
    for (let n = id.parent; n; n = n.parent) {
      if (!ts.isFunctionLike(n) || !n.parameters.some((p) => ts.isIdentifier(p.name) && p.name.text === id.text)) continue;
      const by = ts.isCallExpression(n.parent) && ts.isIdentifier(n.parent.expression) ? n.parent.expression.text : "";
      return INERT.has(by) ? by : "";
    }
    return "";
  };
  const visit = (n) => {
    if (exported && n.parent === file && !n.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) return;
    const callee = ts.isCallExpression(n) ? n.expression : null;
    if (callee && ((ts.isIdentifier(callee) && local.has(callee.text)) || (ts.isPropertyAccessExpression(callee) && LAUNCHERS.has(callee.name.text)))) {
      calls++;
      const signal = n.arguments.filter((a) => ts.isObjectLiteralExpression(a)).flatMap((a) => [...a.properties]).find((p) => p.name?.text === "signal");
      const value = signal && ts.isPropertyAssignment(signal) ? signal.initializer : null;
      if (!signal) fault(n, `${ts.isIdentifier(callee) && also.size && !LAUNCHERS.has(callee.text) ? callee.text : "openApp"} with no \`signal:\``);
      else if (value && (value.kind === ts.SyntaxKind.NullKeyword || value.getText() === "undefined")) fault(n, `openApp with \`signal: ${value.getText()}\``);
      else if (value && ts.isPropertyAccessExpression(value) && ts.isIdentifier(value.expression) && inert(value.expression)) fault(n, `openApp with the signal of a ${inert(value.expression)}(), which node:test never aborts`);
    }
    ts.forEachChild(n, visit);
  };
  visit(file);
  return { calls, faults, from };
}

/** What a module exports that opens the app for its caller: a function that takes a `signal`. */
function launchersOf(name, source) {
  const takes = (n) => ts.isBindingElement(n) && ts.isIdentifier(n.name) && n.name.text === "signal";
  const binds = (n) => takes(n) || !!ts.forEachChild(n, (c) => binds(c) || undefined);
  return ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS).statements
    .filter((n) => ts.isFunctionDeclaration(n) && n.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) && n.parameters.some((p) => binds(p.name)))
    .map((n) => n.name.text);
}

test("every openApp in test/*.test.mjs takes a signal that stops it", () => {
  let files = 0;
  const faults = [];
  const helpers = new Set();
  for (const f of readdirSync(here).filter((f) => f.endsWith(".test.mjs")).sort()) {
    const source = readFileSync(join(here, f), "utf8");
    const from = [...scan(f, source).from].filter((m) => m !== "browser.mjs" && !m.endsWith(".test.mjs"));
    for (const m of from) helpers.add(m);
    const also = new Set(from.flatMap((m) => launchersOf(m, readFileSync(join(here, m), "utf8"))));
    const got = scan(f, source, { also });
    if (got.calls) files++;
    faults.push(...got.faults);
  }
  // A module a test opens the app through (its screenshot script's `open`): it passes on the signal it is given.
  for (const m of [...helpers].sort()) faults.push(...scan(m, readFileSync(join(here, m), "utf8"), { exported: true }).faults);
  assert.ok(files > 300, `the files that open the app are found (${files})`);
  assert.deepEqual(faults, [], "pass the test's own `signal: t.signal` (or, shared from before(), a controller after() aborts)");
});

test("the scan: what passes, and what each fault reads", () => {
  const why = (source) => scan("x", source).faults.map((s) => s.replace(/^x:\d+ /, ""));
  const NONE = ["openApp with no `signal:`"];
  for (const ok of [
    "test('a', async (t) => { await openApp({ width: 1, signal: t.signal }); });",
    "const open = (t, opts) => openApp({ ...opts, signal: t.signal });",
    "const open = ({ signal, ...opts }) => openApp({ ...opts, signal });",
    "const stop = new AbortController(); before(async () => { app = await openApp({ signal: stop.signal }); });",
    "describe('d', (t) => { test('a', async (t) => { await openApp({ signal: t.signal }); }); });",
    "// openApp()\nconst said = 'openApp()' + `openApp({})`;",
  ])
    assert.deepEqual(why(ok), [], ok);
  for (const bad of [
    "test('a', async () => { await openApp(); });",
    "test('a', async (t) => { await openApp({ width: 1 }); /* signal: t.signal */ });",
    "test('a', async (t) => { await openApp(opts); });",
    "import { openApp as openDemo } from './browser.mjs'; openDemo({ room: 1 });",
    "const { openAppWithRoom: open } = await import('./browser.mjs'); open({});",
    "const m = await import('./browser.mjs'); m.openApp({});",
  ])
    assert.deepEqual(why(bad), NONE, bad);
  assert.deepEqual(why("openApp({ signal: undefined });"), ["openApp with `signal: undefined`"]);
  // A module a test imports: what it exports, never what it runs as a script.
  const shots = "export async function open(v) { return openApp({ width: v }); }\nasync function main() { await openApp({}); }";
  assert.deepEqual(scan("x", shots, { exported: true }).faults, ["x:1 openApp with no `signal:`"]);
  // And the test that calls it hands its own signal on.
  const world = "export async function openWorld(v, { signal = null } = {}) { return openApp({ signal }); }\nexport function rows(hub) {}";
  assert.deepEqual(launchersOf("x", world), ["openWorld"]);
  const also = new Set(["openWorld"]);
  assert.deepEqual(scan("x", "import { openWorld } from './w.mjs'; openWorld(v);", { also }).faults, ["x:1 openWorld with no `signal:`"]);
  assert.deepEqual(scan("x", "import { openWorld } from './w.mjs'; openWorld(v, { signal: t.signal });", { also }).faults, []);
  for (const by of ["before", "describe"]) assert.deepEqual(why(`${by}(async (t) => { app = await openApp({ signal: t.signal }); });`), [`openApp with the signal of a ${by}(), which node:test never aborts`]);
});
