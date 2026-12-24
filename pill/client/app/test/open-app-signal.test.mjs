// Every openApp (browser.mjs) a test file calls takes a `signal`. node:test runs no `finally` of a test it timed out: with
// no signal the app's hub, node and Chrome stay up, hold the file's process open and load every test after it.
//
// In a test: the test's own, `signal: t.signal`; a helper takes `t` (or the signal) from its caller, and every caller hands
// it on. An app shared from `before`: the file's own AbortController, aborted by `after`. Never the hook's or the suite's
// `t.signal`: node:test aborts neither, not even as it times one out (browser-launch-cleanup.test.mjs runs such a file).
// Nor one test's signal for an app the next test uses: it is aborted as its own test ends, passed or not.
//
// What it can't follow it lets by: a helper kept in an object or a Map, a signal a function works out (`AbortSignal.any`),
// a value handed over as `t` that it can't read (a loop's own variable). Options handed over whole are the other way about: a
// fault unless they are seen to hold one (`phone(await world(t))` where `world` is the file's own and hands back `signal`).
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
const TESTS = new Set(["test", "it"]);
const ENDINGS = ["after", "afterEach"];
const HOOKS = ["before", "beforeEach", ...ENDINGS];

/** What a launcher needs of its caller: the signal at `path` in argument `i`. `strict`: one that can't be made out is none. */
const LAUNCH = { i: 0, path: ["signal"], strict: true };

/** `e` out of its parentheses and `await`s. */
const bare = (e) => {
  while (e && (ts.isParenthesizedExpression(e) || ts.isAwaitExpression(e))) e = e.expression;
  return e;
};
const isAssign = (n) => ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
const EQUALITY = new Set([ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken]);
const isNothing = (e) => e.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(e) && e.text === "undefined");
const isPlain = (e) => ts.isLiteralExpression(e) || ts.isTemplateExpression(e) || ts.isArrayLiteralExpression(e) || ts.isFunctionLike(e) || e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword;
/** Taken as `t`, not as options: `(t) => … t.signal`. */
const isContext = (p) => ts.isIdentifier(p) && /^(t|ctx|context|test)$/.test(p.text);
const isExported = (n) => !!n.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
const keyOf = (name) => (name && ts.isComputedPropertyName(name) ? name.expression.text : name?.text);

/** The modules beside it that a file imports. */
function importsOf(source) {
  const from = new Set();
  // Parsed: `ts.preProcessFile` takes a backtick in a regex for a template's, and loses the imports after it.
  const walk = (n) => {
    if (ts.isStringLiteral(n) && /^\.\/[\w.-]+\.mjs$/.test(n.text) && (ts.isImportDeclaration(n.parent) || (ts.isCallExpression(n.parent) && n.parent.expression.kind === ts.SyntaxKind.ImportKeyword))) from.add(n.text.slice(2));
    ts.forEachChild(n, walk);
  };
  walk(ts.createSourceFile("x.mjs", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS));
  return from;
}

/** A file's source with its names resolved: which declaration each one is, shadowing and all. */
function parse(name, source) {
  const at = `/${name}.mjs`;
  const file = ts.createSourceFile(at, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const options = { allowJs: true, noLib: true, noResolve: true, types: [], target: ts.ScriptTarget.Latest, module: ts.ModuleKind.ESNext };
  const host = { getSourceFile: (f) => (f === at ? file : undefined), fileExists: (f) => f === at, readFile: () => undefined, writeFile() {}, getDefaultLibFileName: () => "", getCurrentDirectory: () => "/", getCanonicalFileName: (f) => f, useCaseSensitiveFileNames: () => true, getNewLine: () => "\n" };
  const checker = ts.createProgram([at], options, host).getTypeChecker();
  const symbolOf = (id) => (ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id ? checker.getShorthandAssignmentValueSymbol(id.parent) : checker.getSymbolAtLocation(id));
  const calls = [];
  /** The file's uses of each name, by its text: neither where it is declared nor a property called the same. */
  const uses = new Map();
  const walk = (n) => {
    if (ts.isCallExpression(n)) calls.push(n);
    if (ts.isIdentifier(n)) {
      const p = n.parent;
      const named = p.name === n && !ts.isShorthandPropertyAssignment(p);
      if (!named && p.propertyName !== n) uses.set(n.text, [...(uses.get(n.text) ?? []), n]);
    }
    ts.forEachChild(n, walk);
  };
  walk(file);
  const seen = new Map();
  const usesOf = (sym) => {
    if (!seen.has(sym)) seen.set(sym, (uses.get(sym.name) ?? []).filter((id) => symbolOf(id) === sym));
    return seen.get(sym);
  };
  return { file, checker, symbolOf, usesOf, calls };
}

/**
 * The openApp calls of a file's source, and what is wrong with each that has no signal to stop it, or with the call of a
 * helper that was to hand one on: `{ calls, faults, launchers }`.
 * `launchers`: what it exports that opens the app for its caller, each with what it needs of it. `exported`: only the calls
 * inside what the file exports. `also`: more launchers, as `launchers` gives them, by the names they are imported by.
 */
function scan(name, source, { exported = false, also = new Map() } = {}) {
  const { file, checker, symbolOf, usesOf, calls } = parse(name, source);
  const declOf = (sym) => sym?.valueDeclaration ?? sym?.declarations?.[0];

  // ── Names ──
  /** The variable a function is kept in, or its own name. */
  const nameOf = (fn) => {
    if (ts.isFunctionDeclaration(fn)) return fn.name && checker.getSymbolAtLocation(fn.name);
    let p = fn.parent;
    while (ts.isParenthesizedExpression(p)) p = p.parent;
    return ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) ? checker.getSymbolAtLocation(p.name) : undefined;
  };
  /** Whether a variable is given more than its first value, or loses some of it (`delete w.signal`). */
  const written = (sym) => usesOf(sym).some((id) => targetOf(id) || isCut(id));
  /** Whether `id` is what a `delete` takes something from. */
  const isCut = (id) => {
    let n = id;
    while (ts.isParenthesizedExpression(n.parent) || ((ts.isPropertyAccessExpression(n.parent) || ts.isElementAccessExpression(n.parent)) && n.parent.expression === n)) n = n.parent;
    return n !== id && ts.isDeleteExpression(n.parent);
  };
  /** The assignment `id` is a target of (`id = …`, `({ id } = …)`, `id.key = …`), if it is one's. */
  const targetOf = (id) => {
    for (let n = id; n.parent && !ts.isStatement(n.parent) && !ts.isFunctionLike(n.parent); n = n.parent) {
      if (isAssign(n.parent)) return n.parent.left === n ? n.parent : null;
      if (ts.isCallExpression(n.parent) || (ts.isElementAccessExpression(n.parent) && n.parent.argumentExpression === n)) return null;
    }
    return null;
  };
  /** What an expression names, its aliases followed (`const open = openApp`): `{ launch }`, what it needs, or `{ sym }`. */
  const named = (e, seen = new Set()) => {
    e = bare(e);
    if (!e) return [];
    if (ts.isConditionalExpression(e)) return [...named(e.whenTrue, seen), ...named(e.whenFalse, seen)];
    if (ts.isPropertyAccessExpression(e)) return LAUNCHERS.has(e.name.text) ? [{ launch: [LAUNCH] }] : [];
    return ts.isIdentifier(e) ? namedAs(symbolOf(e), e.text, seen) : [];
  };
  const namedAs = (sym, text, seen = new Set()) => {
    const d = declOf(sym);
    if (!d || ts.isImportSpecifier(d) || ts.isBindingElement(d)) {
      const its = d ? (d.propertyName ?? d.name).text : text;
      const launch = LAUNCHERS.has(its) ? [LAUNCH] : also.get(its);
      return launch ? [{ launch }] : [{ text: its }];
    }
    if (seen.has(sym)) return [];
    seen.add(sym);
    const init = ts.isVariableDeclaration(d) && bare(d.initializer);
    // `openApp` handed to a helper, or set later, is the launcher; a function of the file's own by that name is a helper.
    if (LAUNCHERS.has(text) && !ts.isFunctionDeclaration(d) && !(init && ts.isFunctionLike(init))) return [{ launch: [LAUNCH] }];
    const alias = init && (ts.isIdentifier(init) || ts.isPropertyAccessExpression(init) || ts.isConditionalExpression(init)) ? named(init, seen) : [];
    return alias.length ? alias : [{ sym }];
  };
  const callsOf = (sym) => calls.filter((c) => named(c.expression).some((its) => its.sym === sym));
  /** What a call's callback is to node:test: `{ inert: "before" }`, `{ test: true }`, or null. */
  const runs = (callee) => {
    callee = bare(callee);
    if (ts.isPropertyAccessExpression(callee)) {
      const its = callee.name.text;
      if (["only", "skip", "todo"].includes(its)) return runs(callee.expression);
      // `t.before(…)`: a test's own hook is handed that test's signal, which is aborted with it.
      const owner = bare(callee.expression);
      const d = ts.isIdentifier(owner) ? declOf(symbolOf(owner)) : null;
      if (d && ts.isParameter(d)) return TESTS.has(its) ? { test: true } : null;
      return INERT.has(its) ? { inert: its } : TESTS.has(its) ? { test: true } : null;
    }
    if (!ts.isIdentifier(callee)) return null;
    const d = declOf(symbolOf(callee));
    // `import test from "node:test"`, whatever it is called here.
    if (d && ts.isImportClause(d)) return d.parent.moduleSpecifier.text === "node:test" ? { test: true } : null;
    for (const { text } of named(callee)) if (INERT.has(text) || TESTS.has(text)) return INERT.has(text) ? { inert: text } : { test: true };
    return null;
  };
  const roleOf = (fn) => {
    let p = fn;
    while (ts.isParenthesizedExpression(p.parent)) p = p.parent;
    return ts.isCallExpression(p.parent) && p.parent.expression !== p ? runs(p.parent.expression) : null;
  };

  /** Whether a function, or the name of one, is handed to one of `hooks` as a method: `t.after(bye)`. Its owner, if so. */
  const hookedBy = (e, hooks) => {
    while (ts.isParenthesizedExpression(e.parent)) e = e.parent;
    const c = e.parent;
    return ts.isCallExpression(c) && c.expression !== e && ts.isPropertyAccessExpression(c.expression) && hooks.includes(c.expression.name.text) ? bare(c.expression.expression) : null;
  };
  /** A hook of a test's own, `t.before(…)`: what it is handed has that test's signal, aborted with it. */
  const isOwnHook = (e) => {
    const t = hookedBy(e, HOOKS);
    const d = t && ts.isIdentifier(t) ? declOf(symbolOf(t)) : null;
    return !!d && ts.isParameter(d) && (isContext(d.name) || !!roleOf(d.parent)?.test);
  };
  /** Whether a function may hand back nothing: a bare `return;`, or an end that is reached (the binder's own flag). */
  const mayReturnNothing = (fn) => {
    if (!ts.isBlock(fn.body)) return false;
    const isBare = (n) => (ts.isReturnStatement(n) ? !n.expression : !ts.isFunctionLike(n) && !!ts.forEachChild(n, isBare));
    return !!(fn.flags & ts.NodeFlags.HasImplicitReturn) || isBare(fn.body);
  };
  const returned = (fn) => {
    if (!ts.isBlock(fn.body)) return [fn.body];
    const got = [];
    const walk = (n) => {
      if (ts.isReturnStatement(n) && n.expression) got.push(n.expression);
      if (!ts.isFunctionLike(n)) ts.forEachChild(n, walk);
    };
    walk(fn.body);
    return got;
  };

  /** What the file exports under its own name or another: `{ name, sym, text }`, `text` what it is called here. */
  const module = checker.getSymbolAtLocation(file);
  const exportsOf = (module ? checker.getExportsOfModule(module) : []).map((x) => {
    const spec = x.declarations?.find(ts.isExportSpecifier);
    const text = (spec?.propertyName ?? spec?.name)?.text ?? x.name;
    if (spec?.parent.parent.moduleSpecifier) return { name: x.name, text, sym: undefined };
    return { name: x.name, text, sym: spec ? checker.getExportSpecifierLocalTargetSymbol(spec) : x };
  });
  const isShared = (sym) => exportsOf.some((x) => x.sym && declOf(x.sym) === declOf(sym));

  // ── Values: every one an expression may have, at `path` in it ──
  //   { is: "none" } nothing there · "nothing" null or undefined, `text` · "over" a spread that may hold another ·
  //   "inert" a hook's or suite's, `by` · "test" a test's own, `fn` · "param" its function's caller's, `whole` where nothing here
  //   names the signal (`openApp(opts)`) · "own" something else, let by · "unknown" whether there is one can't be made out
  const valueOf = (e, path, seen = new Set()) => {
    e = bare(e);
    if (!e) return [{ is: "none" }];
    if (isNothing(e)) return [path.length ? { is: "none" } : { is: "nothing", text: e.getText() }];
    if (ts.isConditionalExpression(e)) return [...valueOf(e.whenTrue, path, seen), ...valueOf(e.whenFalse, path, seen)];
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return [{ is: "none" }, ...valueOf(e.right, path, seen)];
    if (ts.isPropertyAccessExpression(e)) return valueOf(e.expression, [e.name.text, ...path], seen);
    if (ts.isIdentifier(e)) return valueOfName(symbolOf(e), path, seen);
    if (path.length && ts.isObjectLiteralExpression(e)) return memberOf(e, path, seen);
    if (path.length === 1 && path[0] === "signal" && ts.isNewExpression(e) && e.expression.getText() === "AbortController") return [{ is: "own" }];
    if (path.length && ts.isCallExpression(e)) return valueOfCall(e, path, seen);
    return [{ is: path.length && isPlain(e) ? "none" : "unknown" }];
  };
  /** The values of what is there, whatever it is: `signal: stop.signal`. */
  const there = (its, path) => (path.length ? its : its.map((v) => (v.is === "unknown" ? { is: "own" } : v.is === "param" ? { ...v, whole: false } : v)));
  /** A property of an object literal: the last to set it, and what is before that where it may not. */
  const memberOf = (e, [key, ...rest], seen) => {
    const got = [];
    for (const p of [...e.properties].reverse()) {
      if (ts.isSpreadAssignment(p)) {
        const its = valueOf(p.expression, [key, ...rest], new Set(seen));
        // A helper's `...opts`: whether it holds one is its callers' to say. Any other that can't be read may.
        got.push(...its.filter((v) => v.is !== "none").map((v) => (v.is === "unknown" ? { is: "over" } : v.is === "param" ? { ...v, over: true } : v)));
        if (its.every((v) => v.is !== "none" && v.is !== "unknown" && v.is !== "param")) return got;
      } else if (keyOf(p.name) === key) {
        const value = ts.isPropertyAssignment(p) ? valueOf(p.initializer, rest, seen) : ts.isShorthandPropertyAssignment(p) ? valueOfName(symbolOf(p.name), rest, seen) : [{ is: "unknown" }];
        return [...got, ...there(value, rest)];
      }
    }
    // Nothing named it: a spread that only may is no signal either.
    return [...got.filter((v) => v.is !== "over" && !v.over), { is: "none" }];
  };
  /** What a helper of the file's own hands back, `phone(await world(t))`, its caller's arguments in place of its parameters:
   * only where every way out of it is seen to hand back a signal. */
  const valueOfCall = (call, path, seen) => {
    const its = named(call.expression);
    const sym = its.length === 1 ? its[0].sym : undefined;
    const d = declOf(sym);
    const fn = d && ts.isVariableDeclaration(d) ? bare(d.initializer) : d;
    if (!fn || !ts.isFunctionLike(fn) || !fn.body || fn.asteriskToken || mayReturnNothing(fn) || seen.has(sym) || written(sym)) return [{ is: "unknown" }];
    const got = returned(fn).flatMap((r) => valueOf(r, path, new Set(seen).add(sym)).flatMap((v) => (v.is === "param" && v.fn === fn && !v.over ? handed(call, v, seen) : [v])));
    return got.length && got.every((v) => ["own", "test", "inert"].includes(v.is) || (v.is === "param" && !v.over)) ? got : [{ is: "unknown" }];
  };
  const valueOfName = (sym, path, seen) => {
    const d = declOf(sym);
    if (!d || seen.has(sym) || written(sym)) return [{ is: "unknown" }];
    seen = new Set(seen).add(sym);
    if (path.length && ts.isFunctionDeclaration(d)) return [{ is: "none" }];
    if (!ts.isParameter(d) && !ts.isBindingElement(d) && !ts.isVariableDeclaration(d)) return [{ is: "unknown" }];
    // `{ a: { signal }, ...rest }`: up to the parameter or variable the pattern takes apart.
    let root = d;
    let full = path;
    for (; ts.isBindingElement(root); root = root.parent.parent) {
      if (!ts.isObjectBindingPattern(root.parent)) return [{ is: "unknown" }];
      if (!root.dotDotDotToken) full = [keyOf(root.propertyName ?? root.name), ...full];
      else if (!full.length) return [{ is: "unknown" }];
      else if (root.parent.elements.some((o) => o !== root && keyOf(o.propertyName ?? o.name) === full[0])) return [{ is: "none" }];
    }
    const fallback = d !== root && d.initializer ? { e: d.initializer, path } : null;
    if (ts.isVariableDeclaration(root)) {
      const its = root.initializer ? valueOf(root.initializer, full, seen) : [{ is: "unknown" }];
      return fallback ? its.flatMap((v) => (v.is === "none" ? there(valueOf(fallback.e, path, seen), path) : [v])) : its;
    }
    if (!ts.isParameter(root) || root.dotDotDotToken) return [{ is: "unknown" }];
    const fn = root.parent;
    const role = roleOf(fn);
    if (isOwnHook(fn) && fn.parameters[0] === root && full.length === 1 && full[0] === "signal") return [{ is: "own" }];
    // A callback something else runs: what it is handed is not to be seen.
    if (!role && !nameOf(fn)) return [{ is: "unknown" }];
    if (!role) return [{ is: "param", fn, i: fn.parameters.indexOf(root), path: full, fallback, initial: root.initializer, whole: true }];
    if (fn.parameters[0] !== root || full.length !== 1 || full[0] !== "signal") return [{ is: "unknown" }];
    return [role.inert ? { is: "inert", by: role.inert } : { is: "test", fn }];
  };
  /** What a call hands on where `need` looks, the function's own defaults counted. */
  const handed = (call, { i, path, fallback, initial }, seen = new Set()) => {
    if (call.arguments.slice(0, i + 1).some((a) => ts.isSpreadElement(a))) return [{ is: "unknown" }];
    const arg = call.arguments[i];
    const given = arg && !(initial && bare(arg).text === "undefined") ? arg : initial;
    const its = there(valueOf(given, path, seen), path);
    return fallback ? its.flatMap((v) => (v.is === "none" || v.text === "undefined" ? there(valueOf(fallback.e, fallback.path, seen), fallback.path) : [v])) : its;
  };

  // ── The calls: openApp's, then those of each helper found to pass its caller's signal on ──
  const inScope = (n) => {
    if (!exported) return true;
    while (n.parent !== file) n = n.parent;
    return isExported(n) || exportsOf.some(({ sym }) => declOf(sym)?.pos >= n.pos && declOf(sym).end <= n.end);
  };
  const faults = new Map();
  const fault = (n, why) => faults.set(`${name}:${file.getLineAndCharacterOfPosition(n.getStart()).line + 1} ${why}`, n.getStart());
  /** By helper, what it needs of its callers; by call, whose signal it is handed: a test's, or by a helper's need its callers'. */
  const needs = new Map();
  const owners = new Map();
  const own = (call, owner) => owners.set(call, (owners.get(call) ?? new Set()).add(owner));
  const check = (call, need, label) => {
    for (const v of handed(call, need)) {
      if (v.is === "param") {
        const sym = nameOf(v.fn);
        // Back at a helper the need came through: one that calls itself, or two that call each other.
        const via = [...(need.via ?? []), need.sym];
        if (via.includes(sym)) continue;
        const over = !!(v.over || need.over);
        const context = isContext(v.fn.parameters[v.i].name);
        const strict = !!need.strict && !over && (v.whole || (v.path.length === 1 && !context));
        own(call, needOf(sym, { ...v, over, context, strict, via }));
        // Options that something not to be seen hands it: whether they hold a signal can't be made out.
        if (strict && v.whole && isUnseen(sym) && inScope(call)) fault(call, `${label} with no \`signal:\``);
        continue;
      }
      if (v.is === "test") own(call, v.fn);
      if (!inScope(call)) continue;
      if (v.is === "none" ? !need.over : v.is === "unknown" && need.strict) fault(call, `${label} ${need.context ? "without the `t` whose signal it opens the app with" : need.path.length ? "with no `signal:`" : "without the signal it opens the app with"}`);
      else if (v.is === "nothing") fault(call, `${label} with \`signal: ${v.text}\``);
      else if (v.is === "over" || (v.is === "unknown" && need.over)) fault(call, `${label} with a spread after \`signal:\` that may override it`);
      else if (v.is === "inert") fault(call, `${label} with the signal of a ${v.by}(), which node:test never aborts`);
    }
  };
  const isRun = (e) => !!roleOf(e) || isOwnHook(e);
  /** Whether a helper has callers that can't be seen: handed to something else (`withHub(phone)`), or none in the file. */
  const isUnseen = (sym) => {
    if (isShared(sym)) return false;
    const passed = usesOf(sym).some((id) => {
      let e = id;
      while (ts.isParenthesizedExpression(e.parent) || (ts.isConditionalExpression(e.parent) && e.parent.condition !== e)) e = e.parent;
      // Called, another name for it, or node:test's to run.
      return !(ts.isCallExpression(e.parent) && e.parent.expression === e) && !ts.isVariableDeclaration(e.parent) && !isRun(e);
    });
    return passed || (!callsOf(sym).length && !usesOf(sym).some(isRun));
  };
  /** A helper that passes on what it is handed: noted once, and its callers checked for it. */
  const needOf = (sym, { i, path, fallback, initial, over, context, strict, via }) => {
    const mine = needs.get(sym) ?? new Map();
    needs.set(sym, mine);
    const key = JSON.stringify([i, path, over, strict]);
    if (mine.has(key)) return mine.get(key);
    const need = { sym, i, path, fallback, initial, over, context, strict, via };
    mine.set(key, need);
    for (const call of callsOf(sym)) check(call, need, call.expression.getText());
    // Handed to a hook as it is: `before(openShared)`.
    if (i === 0 && path.length === 1 && path[0] === "signal")
      for (const id of calls.flatMap((c) => [...c.arguments]).filter((a) => ts.isIdentifier(a) && named(a).some((its) => its.sym === sym))) {
        const role = roleOf(id);
        if (role?.inert && inScope(id)) fault(id, `${id.text} with the signal of a ${role.inert}(), which node:test never aborts`);
      }
    return need;
  };
  let count = 0;
  for (const call of calls)
    for (const { launch } of named(call.expression))
      if (launch) {
        if (inScope(call)) count++;
        for (const need of launch) check(call, need, launch[0] === LAUNCH ? "openApp" : call.expression.getText());
      }

  // ── One test's app, used by another ──
  const fnOf = (n) => {
    for (n = n.parent; n && !ts.isFunctionLike(n); n = n.parent);
    return n;
  };
  /** `t.after(() => app?.close())`, `t.after(bye)`: run as the test whose `t` it is ends. */
  const isEnding = (e) => !!hookedBy(e, ENDINGS);
  /** The function that takes the `t` whose end hook `e` is handed to: a test, or a helper handed its `t`. */
  const endedBy = (e) => {
    const t = hookedBy(e, ENDINGS);
    let d = t && ts.isIdentifier(t) ? declOf(symbolOf(t)) : null;
    while (d && ts.isBindingElement(d)) d = d.parent.parent;
    return d && ts.isParameter(d) ? d.parent : null;
  };
  /** The tests that get to `n`, through the helpers it is in: `{ test, end }`, `end` where only as the test ends. */
  const testsAt = (n) => testsFrom(fnOf(n));
  const testsFrom = (from, end = false, seen = new Set()) => {
    for (let fn = from; fn; fn = fnOf(fn)) {
      if (isEnding(fn)) return testsFrom(endedBy(fn), true, seen);
      const role = roleOf(fn);
      if (role) return role.test ? [{ test: fn, end }] : [];
      const sym = nameOf(fn);
      if (!sym) continue;
      const key = `${end} ${declOf(sym).pos}`;
      if (seen.has(key)) return [];
      seen.add(key);
      return usesOf(sym).flatMap((id) => (isEnding(id) ? testsFrom(endedBy(id), true, seen) : testsFrom(fnOf(id), end, seen)));
    }
    return [];
  };
  /** The tests whose signal a call's app is stopped by. */
  const stoppedBy = (call, seen = new Set()) => {
    const got = new Set();
    for (const o of owners.get(call) ?? [])
      if (!o.sym) got.add(o);
      else if (!seen.has(o)) {
        seen.add(o);
        for (const c of callsOf(o.sym)) for (const t of stoppedBy(c, seen)) got.add(t);
      }
    return got;
  };
  /** The calls that open the app an expression holds: `await open(t)`, `{ app }`, `await onHub(PALS, () => openApp(…))`. `key`: that
   * property of it alone, where it can be told from the others. */
  const opens = (e, seen = new Set(), key = null) => {
    e = bare(e);
    if (!e || seen.has(e)) return [];
    seen.add(e);
    if (ts.isConditionalExpression(e)) return [...opens(e.whenTrue, seen, key), ...opens(e.whenFalse, seen, key)];
    if (isAssign(e)) return opens(e.right, seen, key);
    if (ts.isObjectLiteralExpression(e)) return e.properties.filter((p) => !key || ts.isSpreadAssignment(p) || keyOf(p.name) === key).flatMap((p) => (ts.isPropertyAssignment(p) ? opens(p.initializer, seen) : ts.isShorthandPropertyAssignment(p) ? opensOf(symbolOf(p.name), seen) : []));
    if (ts.isIdentifier(e)) return opensOf(symbolOf(e), seen);
    if (!ts.isCallExpression(e)) return [];
    const its = named(e.expression);
    if (its.some((c) => c.launch)) return [e];
    for (const { sym } of its) {
      const d = declOf(sym);
      const fn = d && ts.isVariableDeclaration(d) ? bare(d.initializer) : d;
      if (sym && needs.has(sym) && fn && ts.isFunctionLike(fn)) return returned(fn).some((r) => opens(r, seen, key).length) ? [e] : [];
    }
    return e.arguments.filter((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a)).flatMap((a) => returned(a).flatMap((r) => opens(r, seen, key)));
  };
  const opensOf = (sym, seen) => {
    let d = declOf(sym);
    while (d && ts.isBindingElement(d)) d = d.parent.parent;
    return d && ts.isVariableDeclaration(d) ? [...opens(d.initializer, seen), ...usesOf(sym).map(targetOf).filter(Boolean).flatMap((w) => opens(w.right, seen))] : [];
  };
  /** An assignment made only while the variable holds nothing: `app ??= …`, `if (!app) app = …`, `if (app) return app; app = …`. */
  const once = (w, sym) => {
    if (w.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return true;
    const about = (n) => usesOf(sym).some((id) => id.pos >= n.pos && id.end <= n.end);
    for (let n = w; n.parent && !ts.isFunctionLike(n); n = n.parent) {
      const p = n.parent;
      if (ts.isIfStatement(p) && p.expression !== n && about(p.expression)) return true;
      if (ts.isConditionalExpression(p) && p.condition !== n && about(p.condition)) return true;
      if (ts.isBinaryExpression(p) && !isAssign(p) && p.right === n && about(p.left)) return true;
      if (ts.isBlock(p) && p.statements.slice(0, p.statements.indexOf(n)).some((s) => ts.isIfStatement(s) && about(s.expression) && (ts.isReturnStatement(s.thenStatement) || (ts.isBlock(s.thenStatement) && s.thenStatement.statements.some(ts.isReturnStatement))))) return true;
    }
    return false;
  };
  /** A use an app already stopped serves as well: closed, let go of (`app = null`) or only asked whether it is there. */
  const isSpent = (id, key) => {
    const w = targetOf(id);
    if (w) return isNothing(bare(w.right));
    let e = id;
    if (key) {
      if (!ts.isPropertyAccessExpression(e.parent) || e.parent.expression !== e) return false;
      e = e.parent;
    }
    for (let p = e.parent; ; e = p, p = p.parent) {
      if (ts.isParenthesizedExpression(p)) continue;
      if (ts.isPropertyAccessExpression(p)) return p.name.text === "close" && ts.isCallExpression(p.parent) && p.parent.expression === p;
      if (ts.isPrefixUnaryExpression(p)) return p.operator === ts.SyntaxKind.ExclamationToken;
      if (ts.isIfStatement(p)) return true;
      if (ts.isConditionalExpression(p)) return p.condition === e;
      if (ts.isBinaryExpression(p)) {
        const op = p.operatorToken.kind;
        if (EQUALITY.has(op)) return isNothing(bare(p.left === e ? p.right : p.left));
        if (op === ts.SyntaxKind.AmpersandAmpersandToken && p.left === e) return true;
        if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken) continue;
        return false;
      }
      if (!ts.isCallExpression(p) || p.expression === e) return false;
      // `assert.ok(app)`, `assert.equal(app, null)`.
      const [, how] = /^assert(?:\.(\w+))?$/.exec(p.expression.getText()) ?? [null, null];
      if (how === null) return false;
      const at = p.arguments.indexOf(e);
      if (how === undefined || how === "ok") return at === 0;
      return /^(not)?(deep)?(strict)?equal$/i.test(how) && at < 2 && !!p.arguments[1 - at] && isNothing(bare(p.arguments[1 - at]));
    }
  };
  const kept = new Map();
  for (const call of owners.keys())
    for (let n = call; n.parent && !ts.isStatement(n.parent); n = n.parent)
      if (isAssign(n.parent) && n.parent.right === n && opens(n).includes(call)) {
        const targets = (e) => {
          if (ts.isIdentifier(e)) return [{ sym: symbolOf(e) }];
          if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression)) return [{ sym: symbolOf(e.expression), key: e.name.text }];
          if (!ts.isObjectLiteralExpression(e)) return [];
          return e.properties.flatMap((p) => (ts.isShorthandPropertyAssignment(p) ? [{ sym: symbolOf(p.name), of: p.name.text }] : ts.isPropertyAssignment(p) ? targets(p.initializer).map((its) => ({ ...its, of: keyOf(p.name) })) : []));
        };
        for (const { sym, key, of } of targets(bare(n.parent.left))) if (sym && opens(n, new Set(), of).includes(call)) kept.set(`${sym.name}.${key ?? ""}@${call.pos}`, { sym, key, call });
      }
  for (const { sym, key, call } of kept.values()) {
    const mine = stoppedBy(call);
    if (!mine.size || !inScope(call)) continue;
    const at = usesOf(sym).filter((id) => !key || !ts.isPropertyAccessExpression(id.parent) || id.parent.name.text === key);
    const writes = at.map((id) => ({ id, w: targetOf(id) })).filter(({ w }) => w);
    const afresh = writes.filter(({ w }) => !isNothing(bare(w.right)) && !once(w, sym)).flatMap(({ w }) => testsAt(w));
    const reads = at.filter((id) => !isSpent(id, key) && writes.every((x) => x.id !== id || once(x.w, sym)));
    const within = (t, a) => t.pos >= a.pos && t.end <= a.end;
    // Not in a test that opens its own (as it ends is too late for what comes before), and run once the app's own test is
    // over: after it, or around it. The end hook of its own test, or of one around that, is where an app is closed.
    const others = reads.flatMap(testsAt).filter(({ test, end }) => !afresh.some((a) => within(test, a.test) && (end || !a.end)) && [...mine].some((a) => test.pos >= a.end || (!end && test !== a && within(a, test))));
    if (others.length) fault(call, `an app on one test's signal, used by the test at line ${file.getLineAndCharacterOfPosition(others[0].test.parent.getStart()).line + 1}`);
  }

  // ── What it exports that opens the app for its caller ──
  const launchers = new Map();
  /** A `signal` it takes by name is its caller's to give, wherever it goes. */
  const asked = (fn) =>
    fn.parameters.flatMap((p, i) => (ts.isObjectBindingPattern(p.name) ? p.name.elements.filter((b) => keyOf(b.propertyName ?? b.name) === "signal").map(() => ({ i, path: ["signal"], strict: true })) : ts.isIdentifier(p.name) && p.name.text === "signal" ? [{ i, path: [], strict: false }] : []));
  for (const { name: as, sym, text } of exportsOf) {
    // From another module, or another name for a launcher.
    const alias = (sym ? namedAs(sym, text) : LAUNCHERS.has(text) ? [{ launch: [LAUNCH] }] : []).flatMap((c) => c.launch ?? []);
    if (alias.length) launchers.set(as, alias);
    const d = declOf(sym);
    const e = d && ts.isVariableDeclaration(d) ? bare(d.initializer) : d;
    if (alias.length || !e || !ts.isFunctionLike(e)) continue;
    const found = asked(e);
    for (const [s, mine] of needs) if (declOf(s) === d) for (const n of mine.values()) if (!found.some((f) => f.i === n.i && `${f.path}` === `${n.path}`)) found.push({ ...n, fallback: null, initial: null });
    if (found.length) launchers.set(as, found);
  }
  return { calls: count, faults: [...faults].sort((a, b) => a[1] - b[1]).map(([f]) => f), launchers };
}

test("every openApp in test/*.test.mjs takes a signal that stops it", () => {
  let files = 0;
  const faults = [];
  const helpers = new Map();
  /** A module a test opens the app through (its screenshot script's `open`): it passes on the signal it is given. */
  const helper = (m) => {
    if (!helpers.has(m)) helpers.set(m, scan(m, readFileSync(join(here, m), "utf8"), { exported: true }));
    return helpers.get(m);
  };
  for (const f of readdirSync(here).filter((f) => f.endsWith(".test.mjs")).sort()) {
    const source = readFileSync(join(here, f), "utf8");
    const also = new Map([...importsOf(source)].filter((m) => m !== "browser.mjs" && !m.endsWith(".test.mjs")).flatMap((m) => [...helper(m).launchers]));
    const got = scan(f, source, { also });
    if (got.calls) files++;
    faults.push(...got.faults);
  }
  for (const m of [...helpers.keys()].sort()) faults.push(...helpers.get(m).faults);
  assert.ok(files > 300, `the files that open the app are found (${files})`);
  assert.deepEqual(faults, [], "pass the test's own `signal: t.signal` (or, shared from before(), a controller after() aborts)");
});

const why = (source, opts) => scan("x", source, opts).faults.map((s) => s.replace(/^x:/, ""));
/** Each source, and what the scan reads of it: `line why`. */
const reads = (cases) => {
  for (const [source, ...faults] of cases) assert.deepEqual(why(source), faults, source);
};

test("the scan: what passes, and what each fault reads", () => {
  const NONE = "1 openApp with no `signal:`";
  reads([
    ["test('a', async (t) => { await openApp({ width: 1, signal: t.signal }); });"],
    ["const open = (t, opts) => openApp({ ...opts, signal: t.signal });"],
    ["const open = ({ signal, ...opts }) => openApp({ ...opts, signal });"],
    ["const stop = new AbortController(); before(async () => { app = await openApp({ signal: stop.signal }); });"],
    ["describe('d', (t) => { test('a', async (t) => { await openApp({ signal: t.signal }); }); });"],
    ["// openApp()\nconst said = 'openApp()' + `openApp({})`;"],
    ["test('a', async () => { await openApp(); });", NONE],
    ["test('a', async (t) => { await openApp({ width: 1 }); /* signal: t.signal */ });", NONE],
    ["test('a', async (t) => { await openApp(opts); });", NONE],
    ["import { openApp as openDemo } from './browser.mjs'; openDemo({ room: 1 });", NONE],
    ["const { openAppWithRoom: open } = await import('./browser.mjs'); open({});", NONE],
    ["const m = await import('./browser.mjs'); m.openApp({});", NONE],
    ["const phone = (t, openApp) => openApp({ width: 390 });", NONE],
    ["let openApp;\nbefore(async () => { ({ openApp } = await import('./browser.mjs')); });\ntest('a', () => openApp({}));", "3 openApp with no `signal:`"],
    ["const openApp = ({ signal }) => openDemo({ signal, room: 1 });\nimport { openApp as openDemo } from './browser.mjs';\ntest('a', () => openApp({}));", "3 openApp with no `signal:`"],
    // Options handed over whole: a fault where they can't be read, at the helper itself where its callers can't be.
    ["const phone = (opts) => openApp(opts);\ntest('a', (t) => phone({ signal: t.signal }));\ntest('b', () => phone(more()));\ntest('c', () => phone({}));", "3 phone with no `signal:`", "4 phone with no `signal:`"],
    ["import { size } from './sizes.mjs';\nconst phone = (opts) => openApp(opts);\nphone(size);", "3 phone with no `signal:`"],
    ["const phone = (opts) => openApp(opts);\nconst size = {};\nsize.width = 390;\nphone(size);", "4 phone with no `signal:`"],
    ["const phone = ({ opts }) => openApp(opts);\nphone({ opts: more() });", "2 phone with no `signal:`"],
    ["const phone = (opts) => openApp(opts);\ntest('a', () => withHub(phone));", NONE],
    ["const phone = (opts) => openApp(opts);\ntest('a', (t) => phone({ signal: t.signal }));\ntest('b', () => withHub(phone));", NONE],
    ["const phone = (opts) => openApp(opts);\nconst dark = (opts) => phone(opts);\ntest('a', () => withHub(dark));", "2 phone with no `signal:`"],
    ["const phone = (opts) => openApp(opts);\ntest('a', phone);\nconst small = phone;\ntest('b', (t) => small({ signal: t.signal }));"],
    ["const phone = ({ signal, ...opts }) => openApp({ ...opts, signal });\ntest('a', () => withHub(phone));"],
    ["const phone = (o) => { if (o.next) phone(o.next); return openApp({ signal: o.signal }); };\ntest('a', (t) => phone({ signal: t.signal, next: { signal: t.signal } }));"],
    ["const a = (o) => b(o.x);\nconst b = (o) => { a(o.y); return openApp({ signal: o.signal }); };\ntest('a', (t) => b({ signal: t.signal }));"],
    ["openApp({ signal: undefined });", "1 openApp with `signal: undefined`"],
    ["openApp({ signal: null });", "1 openApp with `signal: null`"],
  ]);
  for (const by of ["before", "describe"]) reads([[`${by}(async (t) => { app = await openApp({ signal: t.signal }); });`, `1 openApp with the signal of a ${by}(), which node:test never aborts`]]);
  // A module a test imports: what it exports, never what it runs as a script.
  assert.deepEqual(why("export async function open(v) { return openApp({ width: v }); }\nasync function main() { await openApp({}); }", { exported: true }), [NONE]);
  // Its imports: the parser's, which a backtick in a regex doesn't throw off.
  assert.deepEqual([...importsOf("import { a } from './a.mjs';\nconst tick = /`[^)]/;\nconst b = await import('./b.mjs');\n// import './c.mjs'\nconst said = \"import('./d.mjs')\";\nimport 'node:fs';")], ["a.mjs", "b.mjs"]);
});

test("the scan: a local helper's callers hand on the `t` or the signal it opens the app with", () => {
  const T = "phone without the `t` whose signal it opens the app with";
  const NONE = "phone with no `signal:`";
  const taken = "const phone = ({ signal }) => openApp({ signal });\n";
  const phone = "async function phone(t, w) { return openApp({ width: w, signal: t.signal }); }\n";
  reads([
    [`${phone}test('a', async (t) => { await phone(t); });`],
    [`${phone}test('a', async () => { await phone(); });`, `2 ${T}`],
    [`${phone}test('a', async (t) => { await phone(undefined, 390); await phone(390); await phone({}); });`, `2 ${T}`],
    // A controller serves as `t`; another helper's `t` is its own callers' to give.
    [`${phone}const stop = new AbortController(); before(() => phone(stop));`],
    [`${phone}const dark = (t) => phone(t, 390);\ntest('a', (t) => dark(t));\ntest('b', () => dark());`, "4 dark without the `t` whose signal it opens the app with"],
    // Called before it is declared, kept in a variable, under another name.
    ["test('a', () => phone());\nconst phone = async (t) => openApp({ signal: t.signal });", `1 ${T}`],
    [`${phone}const small = phone; test('a', () => small());`, "2 small without the `t` whose signal it opens the app with"],
    // Taken apart, in its head or its body.
    ["const phone = ({ signal: s }) => openApp({ signal: s });\ntest('a', (t) => phone(t)); test('b', (t) => phone({ signal: t.signal }));\nphone({});", "3 phone with no `signal:`"],
    ["const phone = (t) => { const { signal } = t; return openApp({ signal }); };\nphone();", `2 ${T}`],
    ["const phone = (w, signal) => openApp({ signal });\ntest('a', (t) => phone(390, t.signal));\ntest('b', () => phone(390));\ntest('c', () => phone(390, null));", "3 phone without the signal it opens the app with", "4 phone with `signal: null`"],
    // Its own default counts: none, or the file's.
    ["const phone = ({ signal = null } = {}) => openApp({ signal });\ntest('a', () => phone());", "2 phone with `signal: null`"],
    ["const stop = new AbortController();\nconst phone = ({ signal = stop.signal } = {}) => openApp({ signal });\nbefore(() => phone());"],
    // Handed over whole, and seen to hold one: a controller, a test's own hook's context, what a helper hands back.
    [`${taken}const stop = new AbortController();\nbefore(() => phone(stop));`],
    [`${taken}test('a', (t) => { t.before((c) => phone(c)); t.beforeEach(async (c) => { await phone(c); }); });`],
    [`${taken}const open = (c) => phone(c);\ntest('a', (t) => { t.before(open); });`],
    [`${taken}const world = async (t) => ({ width: 390, signal: t.signal });\ntest('a', async (t) => phone(await world(t)));\ntest('b', async (t) => { const w = await world(t); await phone(w); });`],
    [`${taken}async function world({ signal }) { const w = { signal }; if (WIDE) return { signal, width: 1440 }; return w; }\nconst dark = async (t) => phone(await world(t));\ntest('a', (t) => dark(t));`],
    // And still a fault where they are not.
    [`${taken}const stop = new Controller();\nphone(stop);`, `3 ${NONE}`],
    [`${taken}before((c) => phone(c));\nonHub((c) => phone(c));`, "2 phone with the signal of a before(), which node:test never aborts", `3 ${NONE}`],
    [`${taken}const world = async (t) => ({ width: 390 });\ntest('a', async (t) => phone(await world(t)));`, `3 ${NONE}`],
    [`${taken}const world = async (t) => { if (WIDE) return { width: 1440 }; return { signal: t.signal }; };\ntest('a', async (t) => phone(await world(t)));`, `3 ${NONE}`],
    // One way out of `world` with nothing: past its last line, a bare `return;`, or the signal taken off again.
    ...["if (WIDE) return { signal: t.signal };", "if (!WIDE) return; return { signal: t.signal };", "for (const w of SIZES) { if (w) return { signal: t.signal }; }", "try { return { signal: t.signal }; } catch {}", "const w = { signal: t.signal }; delete w.signal; return w;", "const w = { signal: t.signal }; delete w['signal']; return w;"].map((does) => [`${taken}const world = async (t) => { ${does} };\ntest('a', async (t) => phone(await world(t)));`, `3 ${NONE}`]),
    [`${taken}test('a', (t) => { const w = { signal: t.signal }; delete w.signal; return phone(w); });`, `2 ${NONE}`],
    // Every way out with one, or by a throw: a `return;` in a function of its own is not its.
    ...["if (WIDE) return { signal: t.signal }; else return { signal: t.signal, width: 1 };", "if (WIDE) return { signal: t.signal }; throw new Error('narrow');", "switch (WIDE) { case 1: return { signal: t.signal }; default: return { signal: t.signal }; }", "SIZES.forEach((w) => { if (!w) return; seen(w); }); return { signal: t.signal };", "const w = { signal: t.signal }; delete seen[w.signal]; return w;"].map((does) => [`${taken}const world = async (t) => { ${does} };\ntest('a', async (t) => phone(await world(t)));`]),
    [`${taken}const world = async (t) => ({ signal: t.signal });\nbefore(async (t) => phone(await world(t)));\ntest('a', async () => phone(await world()));`, "3 phone with the signal of a before(), which node:test never aborts", `4 ${NONE}`],
    [`${taken}const world = (o) => world(o.next);\ntest('a', (t) => phone(world(t)));`, `3 ${NONE}`],
    [`${taken}import { world } from './w.mjs';\ntest('a', async (t) => phone(await world(t)));`, `3 ${NONE}`],
    // Another `phone`, and another `t`.
    [`${phone}test('a', (t) => { const phone = () => 1; phone(); });`],
    ["test('a', (t) => { const phone = (w) => openApp({ width: w, signal: t.signal }); return phone(390); });"],
  ]);
});

test("the scan: a hook's or a suite's signal, however it gets there", () => {
  const never = (what, by) => `${what} with the signal of a ${by}(), which node:test never aborts`;
  const phone = "const phone = async (t) => openApp({ signal: t.signal });\n";
  reads([
    ["before(async ({ signal }) => { app = await openApp({ signal }); });", `1 ${never("openApp", "before")}`],
    ["before(async ({ signal: s }) => { app = await openApp({ signal: s }); });", `1 ${never("openApp", "before")}`],
    ["before(async (t) => { const { signal } = t; const s = signal; app = await openApp({ signal: s }); });", `1 ${never("openApp", "before")}`],
    [`${phone}before(async (t) => { app = await phone(t); });`, `2 ${never("phone", "before")}`],
    [`${phone}before(async ({ signal }) => { app = await phone({ signal }); });`, `2 ${never("phone", "before")}`],
    [`${phone}before(phone);`, `2 ${never("phone", "before")}`],
    [`${phone}const small = phone;\nbefore(small);`, `3 ${never("small", "before")}`],
    ["test.before(async (t) => { app = await openApp({ signal: t.signal }); });", `1 ${never("openApp", "before")}`],
    ["test.describe('d', { skip: false }, (t) => { test('a', () => openApp({ signal: t.signal })); });", `1 ${never("openApp", "describe")}`],
    ["describe.only('d', (t) => { test('a', () => openApp({ signal: t.signal })); });", `1 ${never("openApp", "describe")}`],
    ["import { before as first } from 'node:test'; first((t) => openApp({ signal: t.signal }));", `1 ${never("openApp", "before")}`],
    // A test's own hook is handed the test's signal: aborted with it.
    ["test('a', (t) => { t.before((c) => openApp({ signal: c.signal })); return t.test('b', ({ signal }) => openApp({ signal })); });"],
    ["test.only('a', ({ signal }) => openApp({ signal }));"],
  ]);
});

test("the scan: a launcher under another name, or exported from a module", () => {
  const NONE = "openApp with no `signal:`";
  reads([
    ["import { openApp } from './browser.mjs';\nconst open = openApp;\nopen({});", `3 ${NONE}`],
    ["const open = openApp; const again = open; again({ width: 1 });", `1 ${NONE}`],
    ["const m = await import('./browser.mjs');\nconst open = m.openAppWithRoom;\nopen();", `3 ${NONE}`],
    ["const open = WAKES ? openAppWithRoom : openApp;\nopen({});", `2 ${NONE}`],
    ["const open = openApp; test('a', (t) => open({ signal: t.signal }));"],
    ["const open = openApp; test('a', () => { const open = () => 1; open(); });"],
  ]);
  const launchers = (source) => [...scan("x", source, { exported: true }).launchers.keys()];
  assert.deepEqual(launchers("export async function openWorld(v, { signal = null } = {}) { return openApp({ signal }); }\nexport function rows(hub) {}"), ["openWorld"]);
  assert.deepEqual(launchers("export const open = async ({ signal }) => openApp({ signal }), rows = (hub) => 1;"), ["open"]);
  assert.deepEqual(launchers("export const open = (t) => openApp({ signal: t.signal });"), ["open"]);
  assert.deepEqual(launchers("export const open = openApp;"), ["open"]);
  assert.deepEqual(launchers("const go = ({ signal }) => openApp({ signal });\nexport { go as open };\nexport { openApp } from './browser.mjs';"), ["open", "openApp"]);
  assert.deepEqual(launchers("import { openApp } from './browser.mjs';\nexport { openApp as open };"), ["open"]);
  assert.deepEqual(launchers("export const open = WAKES ? openAppWithRoom : openApp;"), ["open"]);
  assert.deepEqual(launchers("const m = await import('./browser.mjs');\nexport const open = m.openApp;"), ["open"]);
  assert.deepEqual(why("const go = () => openApp({});\nexport { go as open };\nconst main = () => openApp({});", { exported: true }), [`1 ${NONE}`]);
  // Options handed over whole: the importer's to give.
  const whole = "export const open = (opts) => openApp(opts);";
  assert.deepEqual(why(whole, { exported: true }), []);
  assert.deepEqual(why("import { open } from './w.mjs'; open(more());", { also: scan("x", whole, { exported: true }).launchers }), ["1 open with no `signal:`"]);
  assert.deepEqual(why("export const open = (v) => openApp({ width: v });\nconst main = () => openApp({});", { exported: true }), [`1 ${NONE}`]);
  // And the test that calls one hands its own signal on.
  const world = (source) => scan("x", source, { exported: true }).launchers;
  const named = { also: world("export const openWorld = (v, { signal = null } = {}) => openApp({ signal });") };
  assert.deepEqual(why("import { openWorld } from './w.mjs'; openWorld(v);", named), ["1 openWorld with no `signal:`"]);
  assert.deepEqual(why("import { openWorld as open } from './w.mjs'; open(v, {});", named), ["1 open with no `signal:`"]);
  assert.deepEqual(why("import { openWorld } from './w.mjs'; test('a', (t) => openWorld(v, { signal: t.signal }));", named), []);
  assert.deepEqual(why("import { openWorld } from './w.mjs'; before((t) => openWorld(v, t));", named), ["1 openWorld with the signal of a before(), which node:test never aborts"]);
  const byT = { also: world("export const openWorld = (t) => openApp({ signal: t.signal });") };
  assert.deepEqual(why("import { openWorld } from './w.mjs'; test('a', (t) => openWorld(t)); test('b', () => openWorld());", byT), ["1 openWorld without the `t` whose signal it opens the app with"]);
});

test("the scan: a spread after `signal` that may hold another", () => {
  const OVER = "with a spread after `signal:` that may override it";
  const phone = "const phone = (t, opts = {}) => openApp({ signal: t.signal, ...opts });\n";
  reads([
    ["test('a', (t) => openApp({ signal: t.signal, ...more() }));", `1 openApp ${OVER}`],
    ["import { size } from './sizes.mjs'; test('a', (t) => openApp({ signal: t.signal, ...size }));", `1 openApp ${OVER}`],
    ["test('a', (t) => openApp({ signal: t.signal, ...{ signal: null } }));", "1 openApp with `signal: null`"],
    ["const off = { signal: undefined }; test('a', (t) => openApp({ signal: t.signal, ...(OFF ? off : {}) }));", "1 openApp with `signal: undefined`"],
    // Before it, or seen to hold none.
    ["test('a', (t) => openApp({ ...more(), signal: t.signal }));"],
    ["const size = { width: 1 }; test('a', (t) => openApp({ signal: t.signal, ...size, ...(DIST ? { dist: DIST } : {}), ...(DIST && { dist: DIST }) }));"],
    ["const phone = ({ signal, ...opts }) => openApp({ signal, ...opts }); test('a', (t) => phone({ width: 1, signal: t.signal }));"],
    // A helper's own options: its callers say.
    [`${phone}test('a', (t) => phone(t)); test('b', (t) => phone(t, { width: 1 })); test('c', (t) => phone(t, { signal: stop.signal }));`],
    [`${phone}test('a', (t) => phone(t, { signal: null }));`, "2 phone with `signal: null`"],
    [`${phone}test('a', (t) => phone(t, more()));`, `2 phone ${OVER}`],
  ]);
});

test("the scan: one test's app, used by another", () => {
  const used = (line, by) => `${line} an app on one test's signal, used by the test at line ${by}`;
  const open = "app = await openApp({ signal: t.signal });";
  reads([
    [`let app;\ntest('a', async (t) => { ${open} });\ntest('b', async () => { await app.run('1'); });`, used(2, 3)],
    // Through helpers that open it, hand it back or read it.
    [`let app;\nconst start = async (t) => { ${open} };\nconst title = () => app.run('document.title');\ntest('a', async (t) => { await start(t); });\ntest('b', async () => { await title(); });`, used(2, 5)],
    ["let app, hub;\nconst world = async (t) => { const app = await openApp({ signal: t.signal }); return { app, hub: 1 }; };\ntest('a', async (t) => { ({ app, hub } = await world(t)); });\ntest('b', () => app.run('1'));", used(3, 4)],
    ["const w = {};\ntest('a', async (t) => { w.app = await openApp({ signal: t.signal }); });\ntest('b', () => w.app.run('1'));", used(2, 3)],
    // Opened once, by whichever test is first.
    ["let app;\nconst open = async (t) => (app ??= await openApp({ signal: t.signal }));\ntest('a', (t) => open(t));\ntest('b', (t) => open(t));", used(2, 4)],
    [`let app;\nconst open = async (t) => { if (!app) ${open} return app; };\ntest('a', (t) => open(t));\ntest('b', (t) => open(t));`, used(2, 4)],
    [`let app;\nconst open = async (t) => { if (app) return app; ${open} return app; };\ntest('a', (t) => open(t));\ntest('b', (t) => open(t));`, used(2, 4)],
    [`test('a', async (t) => {\nlet app;\nawait t.test('b', async (t) => { ${open} });\nawait t.test('c', () => app.run('1')); });`, used(3, 4)],
    // By the test it was opened in a subtest of, or by a subtest of a later test.
    [`test('a', async (t) => {\nlet app;\nawait t.test('b', async (t) => { ${open} });\napp.run('1'); });`, used(3, 1)],
    [`let app;\ntest('a', async (t) => { ${open} });\ntest('b', async (t) => { await t.test('c', () => app.run('1')); });`, used(2, 3)],
    // A subtest on its parent's, each parent opening its own; a test done before the app it could have used was opened.
    [`let app;\ntest('a', async (t) => { ${open} await t.test('sub', () => app.run('1')); });\ntest('b', async (t) => { ${open} app.run('2'); });`],
    [`let app;\nconst start = async (t) => { ${open} };\ntest('a', async (t) => { await start(t); await t.test('sub', () => app.run('1')); });\ntest('b', async (t) => { await start(t); app.run('2'); });`],
    [`const stop = new AbortController(); let app;\nbefore(async () => { app = await openApp({ signal: stop.signal }); });\ntest('a', () => app.run('1'));\ntest('b', async (t) => { ${open} app.run('2'); });`],
    // What comes back beside the app is not the app.
    ["let sizes;\nconst measure = async (t) => { const app = await openApp({ signal: t.signal }); return { app, sizes: await app.run('1') }; };\ntest('a', async (t) => { ({ sizes } = await measure(t)); });\ntest('b', () => assert.ok(sizes));"],
    // Closed as the test around it ends.
    [`test('a', async (t) => {\nlet app;\nt.after(() => app?.close());\nawait t.test('b', async (t) => { ${open} }); });`],
    [`test('a', async (t) => {\nlet app;\nconst bye = async () => { app?.hub; await app?.close(); };\nt.after(bye);\nawait t.test('b', async (t) => { ${open} }); });`],
    [`test('a', async (t) => {\nlet app;\nconst bye = () => app.run('1');\nt.after(bye);\nawait t.test('b', async (t) => { ${open} });\nbye(); });`, used(5, 1)],
    // Run by a later test's end hook, in place, by name or through a helper handed its `t`: used by that test.
    ...["t.after(() => app.run('1'));", "t.after(use);", "t.afterEach(use);", "await t.test('c', () => { t.after(use); });", "tidy(t);"].map((does) => [`let app;\nconst use = () => app.run('1');\nconst tidy = (t) => t.after(use);\ntest('a', async (t) => { ${open} });\ntest('b', async (t) => { ${does} });`, used(4, 5)]),
    [`test('a', async (t) => {\nlet app;\nawait t.test('b', async (t) => { ${open} });\nawait t.test('c', (t) => { t.after(() => app.run('1')); }); });`, used(3, 4)],
    // Its own test's end hook, one around it, or a later test's that only closes it or has opened its own.
    [`let app;\nconst use = () => app.run('1');\nconst tidy = (t) => t.after(use);\ntest('a', async (t) => { ${open} t.after(use); t.after(() => app.run('2')); tidy(t); });`],
    [`test('a', async (t) => {\nlet app;\nconst use = () => app.run('1');\nt.after(use);\nt.after(() => app.run('2'));\nawait t.test('b', async (t) => { ${open} }); });`],
    [`let app;\nconst bye = () => app?.close();\ntest('a', async (t) => { ${open} });\ntest('b', (t) => { t.after(bye); t.after(() => app?.close()); });`],
    [`let app;\nconst use = () => app.run('1');\ntest('a', async (t) => { ${open} t.after(use); });\ntest('b', async (t) => { ${open} t.after(use); });`],
    // An app opened only as a test ends is not there for what that test does before.
    [`let app;\ntest('a', async (t) => { ${open} });\ntest('b', async (t) => { t.after(async () => { ${open} }); app.run('1'); });`, used(2, 3)],
    // A later test that only closes it, lets it go or asks whether it is there.
    ...["await app?.close();", "await app.close().catch(() => {});", "if (app) await app.close(); app = null;", "if (app) app = undefined;", "app && (await app.close());", "assert.equal(app, null);", "assert.ok(!app);", "assert.ok(app, 'opened');", "if (WIDE && app !== undefined) skip();"].map((does) => [`let app;\ntest('a', async (t) => { ${open} });\ntest('b', async () => { ${does} });`]),
    ["const w = {};\ntest('a', async (t) => { w.app = await openApp({ signal: t.signal }); });\ntest('b', async () => { if (w.app) await w.app.close(); w.app = null; });"],
    // Any other use beside one of those is still one.
    ...["await app?.close(); app.run('1');", "if (app) app.run('1');", "app && app.run('1');", "assert.equal(app, other);", "(app || other).run('1');", "assert.ok(app.run('1'));", "const { close } = app;", "closed(app);"].map((does) => [`let app;\ntest('a', async (t) => { ${open} });\ntest('b', async () => { ${does} });`, used(2, 3)]),
    ["const w = {};\ntest('a', async (t) => { w.app = await openApp({ signal: t.signal }); });\ntest('b', async () => { if (w.app) await read(w); });", used(2, 3)],
    // Each test its own; a subtest on its parent's; closed by a hook; the file's own signal; not the app but what it said.
    [`let app;\nconst start = async (t) => { if (app) await app.close(); ${open} };\ntest('a', async (t) => { await start(t); app.run('1'); });\ntest('b', async (t) => { await start(t); app.run('1'); });\nafterEach(() => app?.close());`],
    ["test('a', async (t) => { const app = await openApp({ signal: t.signal }); await t.test('b', () => app.run('1')); });"],
    ["const stop = new AbortController(); let app;\nconst start = async (signal) => { app = await openApp({ signal }); };\nbefore(() => start(stop.signal)); test('a', () => app.run('1')); test('b', () => app.run('2'));"],
    ["let title;\ntest('a', async (t) => { title = await (await openApp({ signal: t.signal })).run('document.title'); });\ntest('b', () => assert.equal(title, 'x'));"],
    ["const w = { app: null, seen: 0 };\ntest('a', async (t) => { w.app = await openApp({ signal: t.signal }); });\ntest('b', () => w.seen);"],
  ]);
});
