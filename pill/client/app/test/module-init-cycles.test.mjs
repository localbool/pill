// A module that reads an import as it loads must not sit in an import cycle with the module that import comes from.
// In a cycle the bundle may run the reader first, while the import's module has not run yet: its `const` is not set,
// and the production bundle stops as it boots (`TypeError: <minified> is not a function`, the app never drawn). That
// is what `dictation/VoiceButton.tsx` importing `appLocked` from `shell/BridgeRuntime.tsx` did: the runtime's graph
// reaches `settings/Settings.tsx`, which calls `onDictationSetup` (VoiceButton's) as it loads. Read from the sources
// with the TypeScript parser: every static import (dynamic `import()` runs later), every import read by code that runs
// as its module loads (the top level, an IIFE's body, a class's `extends`, decorators, computed names, `static` fields
// and blocks, an object literal's computed method names; not a function's body, unless it is a local function called
// right then: `init();` runs `init`'s body, and a running body's own `const go = () => …; go();` runs `go`'s), whether it
// is called there (`f()`, `ns.f()`, `new F()`, a tag, `<F />`, `f.call(…)`, `f.bind(…)(…)`), and
// whether what it names is hoisted (a `function` declaration is set before any code of its module runs; a `const`,
// `let`, `var`, `class` or `export default <expression>` is not). Calling a hoisted function early is safe only while
// its body touches none of its module's own not-hoisted state (directly or through its other functions).

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const here = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(here, "../src");

/** A module the bundler reads as code: TypeScript or JavaScript, not a declaration file. */
const isSource = (name) => /\.[cm]?[jt]sx?$/.test(name) && !/\.d\.[cm]?ts$/.test(name);
const sourcesIn = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sourcesIn(join(dir, e.name)) : isSource(e.name) ? [join(dir, e.name)] : []));

const isFile = (p) => existsSync(p) && statSync(p).isFile();

/**
 * A relative specifier as the bundler finds it: the file itself; `./x.js` as the `./x.ts` (or `.tsx`) TypeScript
 * writes it from (`.jsx` → `.tsx`, `.mjs` → `.mts`, `.cjs` → `.cts`); with an extension; or a folder's index. Null
 * for a package or a file that is not code.
 */
function resolveFrom(from, spec) {
  if (!spec.startsWith(".")) return null;
  const base = resolve(dirname(from), spec.split("?")[0]);
  if (isFile(base)) return isSource(base) ? base : null;
  const js = /\.([cm]?)js(x?)$/.exec(base);
  if (js) {
    const stem = base.slice(0, js.index);
    for (const ext of js[2] ? [".tsx"] : [`.${js[1]}ts`, ...(js[1] ? [] : [".tsx"])]) if (isFile(stem + ext)) return stem + ext;
  }
  for (const ext of [".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs", "/index.ts", "/index.tsx", "/index.js", "/index.jsx"]) if (isFile(base + ext)) return base + ext;
  return null;
}

const scriptKind = (file) =>
  file.endsWith(".tsx") ? ts.ScriptKind.TSX : file.endsWith(".jsx") ? ts.ScriptKind.JSX : /\.[cm]?ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JS;

/** The local name of an anonymous `export default` (`export default <expression>`, `export default function () {}`). */
const DEFAULT = "*default*";

/**
 * What one module says: its static edges; the names it imports (local name → [module, imported name]) and the
 * namespaces (`import * as ns`); what it declares at its top level (`function`, with its node, or a `binding`); its
 * exports (exported name → local name), re-exports, namespaces it exports (`export * as ns from`, or an imported
 * namespace passed on by `export { ns }`: exported name → module) and `export *`; the modules it imports later
 * (`import("…")` whose specifier, or a branch of it, resolves: not an edge) and the literal text of those it cannot
 * resolve (`dynamicParts`); and every import read as it loads.
 */
function readModule(file) {
  const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, scriptKind(file));
  const edges = new Set();
  const imported = new Map();
  const namespaces = new Map();
  const decls = new Map();
  const exportsLocal = new Map();
  const reexports = new Map();
  const starAs = new Map();
  const stars = [];
  const dynamic = new Set();
  const has = (node, kind) => ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === kind);
  for (const st of sf.statements) {
    if (has(st, ts.SyntaxKind.DeclareKeyword)) continue;
    const exported = has(st, ts.SyntaxKind.ExportKeyword);
    const exportAs = (local) => exported && exportsLocal.set(has(st, ts.SyntaxKind.DefaultKeyword) ? "default" : local, local);
    if (ts.isImportDeclaration(st)) {
      const clause = st.importClause;
      if (clause?.isTypeOnly) continue;
      const to = resolveFrom(file, st.moduleSpecifier.text);
      if (!to) continue;
      const named = clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : null;
      const names = named ? named.filter((e) => !e.isTypeOnly) : [];
      // `import { type A, type B }`: every name a type, so no edge at run time.
      if (named && !clause.name && named.length > 0 && names.length === 0) continue;
      edges.add(to);
      if (clause?.name) imported.set(clause.name.text, [to, "default"]);
      if (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings)) namespaces.set(clause.namedBindings.name.text, to);
      for (const e of names) imported.set(e.name.text, [to, (e.propertyName ?? e.name).text]);
    } else if (ts.isExportDeclaration(st)) {
      if (st.isTypeOnly) continue;
      const named = st.exportClause && ts.isNamedExports(st.exportClause) ? st.exportClause.elements.filter((e) => !e.isTypeOnly) : null;
      if (named && st.exportClause.elements.length > 0 && named.length === 0) continue;
      if (st.moduleSpecifier) {
        const to = resolveFrom(file, st.moduleSpecifier.text);
        if (!to) continue;
        edges.add(to);
        if (!st.exportClause) stars.push(to);
        else if (ts.isNamespaceExport(st.exportClause)) starAs.set(st.exportClause.name.text, to);
        else if (named) for (const e of named) reexports.set(e.name.text, [to, (e.propertyName ?? e.name).text]);
      } else if (named) {
        // `export { a, b as c }` of names declared (or imported) here: resolved below, keeping what they were declared as.
        for (const e of named) exportsLocal.set(e.name.text, (e.propertyName ?? e.name).text);
      }
    } else if (ts.isExportAssignment(st)) {
      // `export default <expression>`: set as the module runs, not before.
      if (!st.isExportEquals) {
        decls.set(DEFAULT, { kind: "binding" });
        exportsLocal.set("default", DEFAULT);
      }
    } else if (ts.isFunctionDeclaration(st)) {
      const local = st.name?.text ?? DEFAULT;
      // An overload's signature has no body; the implementation's declaration is the one that runs.
      if (st.body) decls.set(local, { kind: "function", node: st });
      exportAs(local);
    } else if (ts.isClassDeclaration(st) || ts.isEnumDeclaration(st) || (ts.isModuleDeclaration(st) && ts.isIdentifier(st.name))) {
      const local = st.name?.text ?? DEFAULT;
      decls.set(local, { kind: "binding" });
      exportAs(local);
    } else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) for (const n of namesOf(d.name)) {
        // `const f = () => …` / `function () {…}`: not hoisted, but a function whose body runs wherever it is called.
        const init = d.initializer && ts.isIdentifier(d.name) && stripWrappers(d.initializer);
        decls.set(n, init && isRunnableFn(init) ? { kind: "binding", fn: init } : { kind: "binding" });
        exportAs(n);
      }
    }
  }
  // `export { x }` of an imported `x` (or namespace) passes the import on (a live re-export, not a read).
  for (const [name, local] of exportsLocal) if (!decls.has(local) && (imported.has(local) || namespaces.has(local))) {
    if (imported.has(local)) reexports.set(name, imported.get(local));
    else starAs.set(name, namespaces.get(local));
    exportsLocal.delete(name);
  }
  // A later `import(…)` (only a call: `typeof import("…")` is a type, and comments are not code). Its specifier
  // resolved, or else the literal text in it (a template's parts, a `+` chain's strings, a specifier not resolved).
  const dynamicParts = [];
  const findDynamic = (n) => {
    if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && n.arguments[0]) {
      for (const spec of branchesOf(n.arguments[0])) {
        const to = ts.isStringLiteralLike(spec) ? resolveFrom(file, spec.text) : null;
        if (to) dynamic.add(to);
        else dynamicParts.push(...literalParts(spec));
      }
    }
    ts.forEachChild(n, findDynamic);
  };
  findDynamic(sf);
  const reads = [];
  // Each module-local function called as the module loads is followed once (its body runs then too): what it reads,
  // and the local functions it calls in turn, count as read at the top-level line that first calls it.
  const followed = new Set();
  const readsOf = (root, mode, via) => readsIn(root, mode, (r) => {
    // `r.via`: the inner functions `readsIn` followed to reach the read (`go()` of `init() → go() → make`).
    const at = { line: via ? via.line : r.line, shown: (s) => [...(via ? [via.chain] : []), ...r.via.map((n) => `${n}()`), s].join(" → ") };
    if (r.member !== undefined && namespaces.has(r.name)) {
      // `ns.f` reads `f` of the namespace's module; a bare or computed `ns` is left alone (the namespace object itself).
      if (r.member) reads.push({ shown: at.shown(`${r.name}.${r.member}`), from: namespaces.get(r.name), name: r.member, invoked: r.memberInvoked, line: at.line });
    } else if (imported.has(r.name)) {
      const [from, name] = imported.get(r.name);
      reads.push({ shown: at.shown(r.name), from, name, invoked: r.invoked, line: at.line });
    } else if (r.invoked && !followed.has(r.name)) {
      // `f()`, `f.call(…)`, `<F />`; a generator's body does not run when it is called.
      const d = decls.get(r.name);
      const fn = d?.kind === "function" ? d.node : d?.fn;
      if (!fn || fn.asteriskToken) return;
      followed.add(r.name);
      readsOf(fn, "call", { line: at.line, chain: at.shown(`${r.name}()`) });
    }
  });
  for (const st of sf.statements) readsOf(st, false, null);
  return { edges, imported, namespaces, decls, exportsLocal, reexports, starAs, stars, dynamic, dynamicParts, reads };
}

/** What an expression may evaluate to: each branch of `c ? a : b`, `a ?? b`, `a || b` (in turn), else itself. */
function branchesOf(e) {
  e = stripWrappers(e);
  if (ts.isConditionalExpression(e)) return [...branchesOf(e.whenTrue), ...branchesOf(e.whenFalse)];
  const op = ts.isBinaryExpression(e) && e.operatorToken.kind;
  if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) return [...branchesOf(e.left), ...branchesOf(e.right)];
  return [e];
}

/** The literal text in a specifier: a string's, a template's parts (around each `${…}`), a `+` chain's strings, every branch's. */
function literalParts(e) {
  e = stripWrappers(e);
  const branches = branchesOf(e);
  if (branches.length > 1) return branches.flatMap(literalParts);
  if (ts.isStringLiteralLike(e)) return [e.text];
  if (ts.isTemplateExpression(e)) return [e.head.text, ...e.templateSpans.map((s) => s.literal.text)];
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) return [...literalParts(e.left), ...literalParts(e.right)];
  return [];
}

function namesOf(name) {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap((e) => (ts.isOmittedExpression(e) ? [] : namesOf(e.name)));
}

/** The names a list of statements declares in its own scope (what shadows an outer name inside it). */
function declaredBy(statements) {
  return statements.flatMap((st) =>
    ts.isVariableStatement(st)
      ? st.declarationList.declarations.flatMap((d) => namesOf(d.name))
      : (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st) || ts.isEnumDeclaration(st)) && st.name
        ? [st.name.text]
        : [],
  );
}

const isWrapper = (p, n) =>
  (ts.isParenthesizedExpression(p) || ts.isNonNullExpression(p) || ts.isAsExpression(p) || ts.isSatisfiesExpression(p) || ts.isTypeAssertionExpression(p)) && p.expression === n;

/** Whether what `node` evaluates to is run right there: `x()`, `new x()`, `` x`…` ``, `<X />`, `x.call(…)`, `x.apply(…)`, `x.bind(…)(…)`. */
function invokedAt(node) {
  let n = node;
  while (n.parent && isWrapper(n.parent, n)) n = n.parent;
  const p = n.parent;
  if (!p) return false;
  if ((ts.isCallExpression(p) || ts.isNewExpression(p)) && p.expression === n) return true;
  if (ts.isTaggedTemplateExpression(p) && p.tag === n) return true;
  if ((ts.isJsxOpeningElement(p) || ts.isJsxSelfClosingElement(p)) && p.tagName === n) return true;
  if (!ts.isPropertyAccessExpression(p) || p.expression !== n) return false;
  if (/^(call|apply)$/.test(p.name.text)) return invokedAt(p);
  // `x.bind(…)` makes a function; it runs `x` where that one is run.
  return p.name.text === "bind" && ts.isCallExpression(p.parent) && p.parent.expression === p && invokedAt(p.parent);
}

/** Whether an identifier is a read of a value: not a name being declared, a property's or attribute's name, a label, or an intrinsic JSX tag. */
function isRead(id) {
  const p = id.parent;
  if (p.name === id && !ts.isShorthandPropertyAssignment(p)) return false;
  if (p.propertyName === id || p.label === id || ts.isQualifiedName(p) || ts.isMetaProperty(p) || ts.isJsxNamespacedName(p)) return false;
  if ((ts.isJsxOpeningElement(p) || ts.isJsxSelfClosingElement(p)) && p.tagName === id) return !/^[a-z]/.test(id.text) && !id.text.includes("-");
  return true;
}

const stripWrappers = (e) => {
  while (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isTypeAssertionExpression(e)) e = e.expression;
  return e;
};
const isRunnableFn = (e) => (ts.isFunctionExpression(e) || ts.isArrowFunction(e)) && !e.asteriskToken;

/** The functions a list of statements declares in its own scope, whose bodies run where they are called: name → node. */
function localFnsOf(statements) {
  const out = [];
  for (const st of statements) {
    if (ts.isFunctionDeclaration(st) && st.name && st.body && !st.asteriskToken) out.push([st.name.text, st]);
    else if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations) {
        const init = d.initializer && ts.isIdentifier(d.name) && stripWrappers(d.initializer);
        if (init && isRunnableFn(init)) out.push([d.name.text, init]);
      }
  }
  return out;
}

/**
 * Every value `root` reads as it runs, unshadowed: `{ name, line, invoked, via }` for an identifier (called right there
 * or not), with `member` (a string, or null when computed) and `memberInvoked` for `name.member` / `name["member"]`.
 * `mode` false: only what runs as `root` itself runs, so a function's body counts only when it is called on the spot
 * (an IIFE, `(function () {}).call(this)`), and a class gives what runs as it is defined (`extends`, decorators,
 * computed names, `static` fields and blocks), never its methods or instance fields. `mode` true: every body too.
 * `mode` "call": `root` is a function being called, so its parameters and body run (the functions inside it as with
 * false). Unless true, a running block's own function called there (`{ const go = () => …; go(); }`) runs too: its
 * body is followed once, and what it reads is reported at the line that first called it, `via` naming the functions
 * followed to get there (else `[]`). Types are not values and are skipped.
 */
function readsIn(root, mode, onRead) {
  const deep = mode === true;
  const sf = root.getSourceFile();
  const line = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  // `shadow`: the names declared inside `root` so far, each null, or `{ fn, scope }` for a local function to follow.
  const scoped = (shadow, names) => (names.length ? new Map([...shadow, ...names.map((n) => [n, null])]) : shadow);
  const blockScope = (shadow, statements) => {
    const scope = scoped(shadow, declaredBy(statements));
    if (!deep) for (const [n, fn] of localFnsOf(statements)) scope.set(n, { fn, scope });
    return scope;
  };
  const followed = new Set();
  const follow = (id, shadow, via) => {
    const local = shadow.get(id.text);
    if (!local || followed.has(local.fn) || !invokedAt(id)) return;
    followed.add(local.fn);
    enterFn(local.fn, local.scope, { names: [...via.names, id.text], line: via.line ?? line(id) });
  };
  const enterFn = (fn, shadow, via) => {
    const own = fn.name && (ts.isFunctionExpression(fn) || ts.isClassExpression(fn)) ? [fn.name.text] : [];
    const inner = scoped(shadow, [...own, ...fn.parameters.flatMap((p) => namesOf(p.name))]);
    for (const p of fn.parameters) visit(p, inner, via);
    if (fn.body) visit(fn.body, inner, via);
  };
  const visit = (node, shadow, via) => {
    if (ts.isExpressionWithTypeArguments(node)) {
      // `class A extends B` reads `B`; `implements` names a type.
      if (!(ts.isHeritageClause(node.parent) && node.parent.token === ts.SyntaxKind.ImplementsKeyword)) visit(node.expression, shadow, via);
      return;
    }
    if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isImportEqualsDeclaration(node) || ts.isJsxClosingElement(node)) return;
    if (ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)) return;
    if (ts.isIdentifier(node)) {
      if (!isRead(node)) return;
      if (!shadow.has(node.text)) onRead({ name: node.text, line: via.line ?? line(node), invoked: invokedAt(node), via: via.names });
      else follow(node, shadow, via);
      return;
    }
    if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && ts.isIdentifier(node.expression)) {
      const id = node.expression;
      const member = ts.isPropertyAccessExpression(node) ? node.name.text : ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : null;
      if (!shadow.has(id.text)) onRead({ name: id.text, line: via.line ?? line(node), invoked: invokedAt(id), member, memberInvoked: invokedAt(node), via: via.names });
      else follow(id, shadow, via);
      if (ts.isElementAccessExpression(node)) visit(node.argumentExpression, shadow, via);
      return;
    }
    if (ts.isClassLike(node)) {
      const inner = node.name && ts.isClassExpression(node) ? scoped(shadow, [node.name.text]) : shadow;
      for (const d of ts.getDecorators(node) ?? []) visit(d, shadow, via);
      for (const h of node.heritageClauses ?? []) visit(h, shadow, via);
      for (const m of node.members) {
        for (const d of (ts.canHaveDecorators(m) && ts.getDecorators(m)) || []) visit(d, inner, via);
        if (m.name && ts.isComputedPropertyName(m.name)) visit(m.name.expression, inner, via);
        const isStatic = ts.canHaveModifiers(m) && (ts.getModifiers(m) ?? []).some((k) => k.kind === ts.SyntaxKind.StaticKeyword);
        if (ts.isClassStaticBlockDeclaration(m)) visit(m.body, inner, via);
        else if (ts.isPropertyDeclaration(m)) (deep || isStatic) && m.initializer && visit(m.initializer, inner, via);
        else if (deep && ts.isFunctionLike(m)) enterFn(m, inner, via);
      }
      return;
    }
    if (ts.isFunctionLike(node)) {
      // An object literal's method: its computed name (`{ [k()]() {} }`) runs as the literal is made; a class's
      // members were seen above.
      if (node.name && ts.isComputedPropertyName(node.name) && !ts.isClassLike(node.parent)) visit(node.name.expression, shadow, via);
      // A function's body runs when it is called, not as the code around it runs.
      if (deep) enterFn(node, shadow, via);
      return;
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      let callee = stripWrappers(node.expression);
      const args = [...(node.arguments ?? [])];
      // `(function () {}).bind(this)()`: the bound function's arguments are read as `bind` runs.
      const bound = ts.isCallExpression(callee) && stripWrappers(callee.expression);
      if (bound && ts.isPropertyAccessExpression(bound) && bound.name.text === "bind" && isRunnableFn(stripWrappers(bound.expression))) {
        args.push(...callee.arguments);
        callee = stripWrappers(bound.expression);
      } else if (ts.isPropertyAccessExpression(callee) && /^(call|apply)$/.test(callee.name.text) && isRunnableFn(stripWrappers(callee.expression))) callee = stripWrappers(callee.expression);
      if (isRunnableFn(callee)) {
        // An IIFE: its body runs right here.
        enterFn(callee, shadow, via);
        for (const a of args) visit(a, shadow, via);
        return;
      }
    }
    let inner = shadow;
    if (ts.isBlock(node) || ts.isModuleBlock(node)) inner = blockScope(shadow, node.statements);
    else if (ts.isCaseBlock(node)) inner = blockScope(shadow, node.clauses.flatMap((c) => c.statements));
    else if ((ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) && node.initializer && ts.isVariableDeclarationList(node.initializer))
      inner = scoped(shadow, node.initializer.declarations.flatMap((d) => namesOf(d.name)));
    else if (ts.isCatchClause(node) && node.variableDeclaration) inner = scoped(shadow, namesOf(node.variableDeclaration.name));
    ts.forEachChild(node, (c) => visit(c, inner, via));
  };
  const start = { names: [], line: null };
  if (mode === "call") enterFn(root, new Map(), start);
  else visit(root, new Map(), start);
}

/** The modules read so far (`mod`), and where each export is declared (`exportOf`). */
function moduleGraph() {
  const mods = new Map();
  const mod = (f) => {
    if (!mods.has(f)) mods.set(f, readModule(f));
    return mods.get(f);
  };
  /**
   * Where an export is declared, as what (`function`, `binding`, or `namespace` for `export * as ns`, whose `file` is
   * the namespace's module), through re-exports and `export *`; null if not found.
   */
  const exportOf = (file, name, seen = new Set()) => {
    if (seen.has(`${file}#${name}`)) return null;
    seen.add(`${file}#${name}`);
    const m = mod(file);
    if (m.exportsLocal.has(name)) {
      const local = m.exportsLocal.get(name);
      return { file, local, kind: m.decls.get(local)?.kind ?? "binding" };
    }
    if (m.starAs.has(name)) return { file: m.starAs.get(name), local: "*", kind: "namespace" };
    const re = m.reexports.get(name);
    if (re) return exportOf(re[0], re[1], seen);
    if (name !== "default") for (const s of m.stars) {
      const found = exportOf(s, name, seen);
      if (found) return found;
    }
    return null;
  };
  return { mod, exportOf };
}

/** Every import read as its module loads that may not be set yet: from a module whose graph imports the reader back. */
export function initCycles(root) {
  const { mod, exportOf } = moduleGraph();
  const files = sourcesIn(root);
  for (const f of files) mod(f);
  // One breadth-first walk per starting module, kept: `prev` gives a shortest path from it to every module it reaches.
  const walks = new Map();
  const path = (from, to) => {
    let prev = walks.get(from);
    if (!prev) {
      prev = new Map([[from, null]]);
      const queue = [from];
      for (let i = 0; i < queue.length; i++) for (const w of mod(queue[i]).edges) if (!prev.has(w)) {
        prev.set(w, queue[i]);
        queue.push(w);
      }
      walks.set(from, prev);
    }
    if (from === to || !prev.has(to)) return null;
    const out = [];
    for (let x = to; x; x = prev.get(x)) out.unshift(relative(root, x));
    return out;
  };
  /** Whether calling a hoisted function before its module ran is safe: its body (and its module's functions it reaches) reads none of that module's not-hoisted top-level state. */
  const safeToCall = (file, local, seen = new Set()) => {
    if (seen.has(local)) return true;
    seen.add(local);
    const m = mod(file);
    let safe = true;
    readsIn(m.decls.get(local).node, true, (r) => {
      const d = safe && m.decls.get(r.name);
      if (d && (d.kind !== "function" || !safeToCall(file, r.name, seen))) safe = false;
    });
    return safe;
  };
  const found = [];
  for (const f of files) {
    for (const { shown, from, name, invoked, line } of mod(f).reads) {
      const decl = exportOf(from, name);
      if (decl?.kind === "function" && (!invoked || safeToCall(decl.file, decl.local))) continue;
      // Walked from the module the reader imports, not where the export is declared: that module reaches the
      // declaring one (its re-exports are edges), and a barrel in between may itself request the reader first.
      const owner = decl?.file ?? from;
      const back = path(from, f);
      if (back) found.push(`${relative(root, f)}:${line} ${invoked ? "calls" : "reads"} ${shown} (${relative(root, owner)}) as it loads, and ${relative(root, from)} imports it back: ${back.join(" → ")}`);
    }
  }
  return found;
}

/**
 * Every module under `root` (but `leaf`) that can reach `leaf`'s export `name`: a named import or re-export resolving
 * to it through re-export hops and `export *`; or a namespace (`import * as`, `export * as`, `export *`, a later
 * `import("…")`) whose module has it, directly or inside a namespace it exports in turn.
 */
export function importersOf(root, leaf, name) {
  const { mod, exportOf } = moduleGraph();
  const target = exportOf(leaf, name);
  assert.ok(target, `${relative(root, leaf)} exports ${name}`);
  const reaches = (d, seen) => !!d && ((d.file === target.file && d.local === target.local) || (d.kind === "namespace" && exposes(d.file, seen)));
  const exposes = (file, seen = new Set()) => {
    if (seen.has(file)) return false;
    seen.add(file);
    const m = mod(file);
    const names = new Set([...m.exportsLocal.keys(), ...m.reexports.keys(), ...m.starAs.keys()]);
    return [...names].some((n) => reaches(exportOf(file, n), seen)) || m.stars.some((s) => exposes(s, seen));
  };
  const stem = leaf.replace(/^.*\//, "").replace(/\.[^.]+$/, "");
  const escaped = stem.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&");
  const namesLeaf = new RegExp(`\\b${escaped}\\b`);
  return sourcesIn(root)
    .filter((f) => {
      if (f === leaf) return false;
      const m = mod(f);
      const named = [...m.imported.values(), ...m.reexports.values()].some(([to, n]) => reaches(exportOf(to, n), new Set()));
      const whole = [...m.namespaces.values(), ...m.starAs.values(), ...m.stars, ...m.dynamic].some((to) => exposes(to));
      // Also a later `import()` whose specifier cannot be resolved (a template with `${…}`) but whose literal text names the leaf.
      return named || whole || m.dynamicParts.some((p) => namesLeaf.test(p));
    })
    .map((f) => relative(root, f));
}

test("no module reads an import that may not be set yet as it loads, while that import's module imports it back", () => {
  assert.deepEqual(initCycles(SRC), []);
});

test("the mic reads the App lock from its leaf, never the shell's runtime (whose graph reaches Settings)", () => {
  const voice = readFileSync(resolve(SRC, "dictation/VoiceButton.tsx"), "utf8");
  assert.match(voice, /import \{ appLocked \} from "\.\.\/shell\/appLockState";/);
  assert.doesNotMatch(voice, /from "\.\.\/shell\/BridgeRuntime"/);
  const leaf = readModule(resolve(SRC, "shell/appLockState.ts"));
  assert.deepEqual([...leaf.edges].map((e) => relative(SRC, e)), [], "the leaf imports no module of the app at run time");
});

test("Settings names its pages for Back through a leaf: the call it makes as it loads never meets a module that has not run", () => {
  const settings = readFileSync(resolve(SRC, "settings/Settings.tsx"), "utf8");
  assert.match(settings, /import \{ nameSettingsPages \} from "\.\.\/shell\/settingsPageNames";/);
  assert.match(settings, /^nameSettingsPages\(/m, "Settings registers its page names as it loads");
  const leaf = readModule(resolve(SRC, "shell/settingsPageNames.ts"));
  assert.deepEqual([...leaf.edges].map((e) => relative(SRC, e)), [], "the leaf imports no module of the app at run time");
  assert.equal(leaf.decls.get("nameSettingsPages")?.kind, "function", "a hoisted function, set before any module runs");
});

test("the check finds the cycle it is for (a fixture of the VoiceButton → runtime → Settings shape)", () => {
  const dir = mkdtempSync(join(tmpdir(), "init-cycles-"));
  try {
    mkdirSync(join(dir, "a"));
    writeFileSync(join(dir, "a/voice.ts"), 'import { locked } from "./runtime";\nexport const onSetup = (f: () => void) => f;\nexport function hoisted(f: () => void) { return f; }\nexport const read = () => locked();\n');
    writeFileSync(join(dir, "a/runtime.ts"), 'import "./settings";\nexport const locked = () => false;\n');
    writeFileSync(join(dir, "a/settings.ts"), 'import { onSetup, hoisted } from "./voice";\nimport type { read } from "./voice";\nonSetup(() => {});\nhoisted(() => {});\nexport const later = () => onSetup(() => {});\n');
    const found = initCycles(dir);
    assert.equal(found.length, 1, found.join("\n"));
    assert.match(found[0], /^a\/settings\.ts:3 calls onSetup \(a\/voice\.ts\) as it loads, and a\/voice\.ts imports it back: a\/voice\.ts → a\/runtime\.ts → a\/settings\.ts$/);
    // The leaf shape of the fix: the cycle gone, nothing found.
    writeFileSync(join(dir, "a/voice.ts"), 'import { locked } from "./lock";\nexport const onSetup = (f: () => void) => f;\nexport function hoisted(f: () => void) { return f; }\nexport const read = () => locked();\n');
    writeFileSync(join(dir, "a/lock.ts"), "export const locked = () => false;\n");
    assert.deepEqual(initCycles(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the check sees every way code reads an import as its module loads, and the hoisted functions safe to call early", () => {
  const dir = mkdtempSync(join(tmpdir(), "init-cycles-"));
  try {
    mkdirSync(join(dir, "b"));
    // `state.ts` → `mid.ts` → `consumer.tsx` / `legacy.mjs` → `state.ts`: a cycle, so each reader may run before `state.ts`.
    const state = [
      'import "./mid";',
      "export const make = () => 1;",
      "export const value = 1;",
      "export class Base {}",
      "export function pure(n: number) { return n + 1; }",
      "export function touches() { return value; }",
      "export function viaHelper() { return helper(); }",
      "function helper() { return value; }",
      "function local() { const value = 2; return value; }",
      "export { local, pure as pureAlias };",
      "export default function hoistedDefault() { return local(); }",
      "export const tag = (s: TemplateStringsArray) => s.join('');",
      "export const Comp = () => null;",
      "export function keyedFn() { return { [value]() { return 1; } }; }",
    ];
    writeFileSync(join(dir, "b/state.ts"), state.join("\n"));
    writeFileSync(join(dir, "b/mid.ts"), 'import "./consumer";\nimport "./legacy.mjs";\n');
    writeFileSync(join(dir, "b/index.ts"), 'export * from "./state";\n');
    writeFileSync(join(dir, "b/legacy.mjs"), 'import { make } from "./state.js";\nmake();\nexport const later = () => make();\n');
    // Each line of the reader, with what the check finds on it.
    const consumer = [
      ['import hoistedDefault, { make, value, Base, pure, touches, viaHelper, pureAlias, local, tag, Comp, keyedFn } from "./state";', []],
      ['import * as ns from "./state";', []],
      ['import { make as viaBarrel } from "./index.js";', []],
      ["make();", ["calls make"]],
      ["ns.make();", ["calls ns.make"]],
      ["const x = value;", ["reads value"]],
      ["const y = ns.value + 1;", ["reads ns.value"]],
      ["const o2 = { value };", ["reads value"]],
      ["class Sub extends Base {}", ["reads Base"]],
      ["(() => make())();", ["calls make"]],
      ["(function () { return make(); }).call(null);", ["calls make"]],
      ["tag`x`;", ["calls tag"]],
      ["const el = <Comp />;", ["calls Comp"]],
      ["const el2 = <ns.Comp />;", ["calls ns.Comp"]],
      ["class S { static s = make(); x = make(); m() { return make(); } }", ["calls make"]],
      ["class Q { static { value; } }", ["reads value"]],
      ["export default value;", ["reads value"]],
      ["viaBarrel();", ["calls viaBarrel"]],
      ["touches();", ["calls touches"]],
      ["viaHelper();", ["calls viaHelper"]],
      // A hoisted function that touches none of its module's state is safe to call early: declared, re-exported by
      // `export { local }` or under another name, or `export default function`.
      ["pure(1); pureAlias(1); local(); hoistedDefault(); ns.pure(1);", []],
      // Reading a hoisted function (not calling it) is safe, whatever its body does.
      ["const p = pure; const notCalled = touches;", []],
      // Not as it loads, a type, a property's name, or a shadowed name: none read the import.
      ["export const later = () => make();", []],
      ["class Later { x = value; m() { return make(); } }", []],
      ["let v: typeof value | undefined;", []],
      ["const o = { make: 1, value: () => 1 }; const q = o.make;", []],
      ["{ const make = () => 0; make(); }", []],
      ["((make: () => number) => make())(() => 0);", []],
      ["(function* () { make(); })();", []],
      ["const lower = <div class={'x'} />;", []],
      // The module's own functions called as it loads run their bodies then: each followed once, through the local
      // functions they call in turn, and found at the line that first calls it.
      ["function init() { make(); }", []],
      ["init(); init();", ["calls init() → make"]],
      ["const boot = (n = value) => n; const viaFn = function () { return ns.make(); };", []],
      ["boot(); viaFn.call(null);", ["reads boot() → value", "calls viaFn() → ns.make"]],
      ["function outer() { inner(); } function inner() { return touches(); }", []],
      ["outer();", ["calls outer() → inner() → touches"]],
      // Not called, a body's inner function not called by it, a generator, or a local shadowing the function: none run.
      ["function never() { make(); } const deferred = () => () => make(); function* gen() { make(); }", []],
      ["deferred(); gen(); { const never = () => 0; never(); }", []],
      ["function returnsInner() { const go = () => make(); return go; } returnsInner();", []],
      // A running body's own functions called by it run too (a followed function's, an IIFE's, a block's): followed once.
      ["function initInner() { const go = () => make(); function deeper() { return value; } go(); deeper.call(null); }", []],
      ["initInner();", ["calls initInner() → go() → make", "reads initInner() → deeper() → value"]],
      ["(() => { const go = () => ns.make(); go(); })(); { function blockFn() { return touches(); } blockFn(); }", ["calls go() → ns.make", "calls blockFn() → touches"]],
      // Recursion (`a() → b() → a()`, `r() → r()`, a block's `g() → g()`) ends: each body followed once.
      ["function a() { b(); } function b() { a(); return make(); } function r() { r(); return value; }", []],
      ["a(); r(); { const g = () => g() + make(); g(); }", ["calls a() → b() → make", "reads r() → value", "calls g() → make"]],
      // A local function run as a tag, by `new`, `apply`, `bind(…)(…)`, `<F />`.
      ["const tagged = (s: TemplateStringsArray) => make(); function Made() { value; } const applied = function () { ns.make(); };", []],
      ["const bound = () => value; function Local() { return make(); }", []],
      ["tagged`x`; new Made(); applied.apply(null, []); bound.bind(null)(); const el3 = <Local />;", ["calls tagged() → make", "reads Made() → value", "calls applied() → ns.make", "reads bound() → value", "calls Local() → make"]],
      // `bind(…)(…)` runs an import too; a bound function only made, not run, does not.
      ["touches.bind(null)(); ns.make.bind(null)(); pure.bind(null)(1); (function () { make(); }).bind(null)();", ["calls touches", "calls ns.make", "calls make"]],
      ["const later2 = touches.bind(null);", []],
      // A hoisted function whose object literal's computed method name reads its module's state is not safe early.
      ["keyedFn();", ["calls keyedFn"]],
      // An object literal's computed method name runs as the literal is made; the method's body does not.
      ["const keyed = { [make()]() { return make(); }, get [ns.value]() { return value; } };", ["calls make", "reads ns.value"]],
    ];
    writeFileSync(join(dir, "b/consumer.tsx"), consumer.map(([l]) => l).join("\n"));
    const expected = [
      ...consumer.flatMap(([, hits], i) => hits.map((h) => `b/consumer.tsx:${i + 1} ${h} (b/state.ts)`)),
      "b/legacy.mjs:2 calls make (b/state.ts)",
    ].sort();
    const found = initCycles(dir);
    for (const f of found) {
      // Walked from the module imported: `./index.js` (the barrel) for `viaBarrel`, `./state` for the rest.
      const back = / viaBarrel /.test(f) ? "b/index.ts imports it back: b/index.ts → " : "b/state.ts imports it back: ";
      const reader = f.startsWith("b/legacy.mjs:") ? "b/legacy.mjs" : "b/consumer.tsx";
      assert.equal(f.replace(/^.* as it loads, and /, ""), `${back}b/state.ts → b/mid.ts → ${reader}`, f);
    }
    assert.deepEqual(found.map((f) => f.replace(/ as it loads.*$/, "")).sort(), expected);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the check finds a cycle a barrel alone closes (it requests the reader before the module it re-exports)", () => {
  const dir = mkdtempSync(join(tmpdir(), "init-cycles-"));
  try {
    mkdirSync(join(dir, "c"));
    // `impl.ts` imports nothing, so no cycle runs through it; `barrel.ts` → `reader.ts` → `barrel.ts` does, and a graph
    // that reaches `barrel.ts` first runs `reader.ts` before `impl.ts`.
    writeFileSync(join(dir, "c/reader.ts"), 'import { make } from "./barrel";\nmake();\n');
    writeFileSync(join(dir, "c/barrel.ts"), 'import "./reader";\nexport * from "./impl";\n');
    writeFileSync(join(dir, "c/impl.ts"), "export const make = () => 1;\n");
    assert.deepEqual(initCycles(dir), ["c/reader.ts:2 calls make (c/impl.ts) as it loads, and c/barrel.ts imports it back: c/barrel.ts → c/reader.ts"]);
    writeFileSync(join(dir, "c/barrel.ts"), 'export * from "./impl";\n');
    assert.deepEqual(initCycles(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the one-writer guard sees every way a module reaches an export: re-export hops, namespaces, `export * as`, `import()`", () => {
  const dir = mkdtempSync(join(tmpdir(), "init-cycles-"));
  try {
    mkdirSync(join(dir, "d"));
    // Each module, and whether it reaches `set` of `lock.ts`.
    const files = [
      ["lock.ts", "const set = (v: number) => v;\nexport const get = () => 0;\nexport { set };\n", null],
      ["runtime.ts", 'import { set } from "./lock";\n', true],
      ["hop.ts", 'export { set as put } from "./lock";\n', true],
      ["viaHop.ts", 'import { put } from "./hop";\n', true],
      ["nsHop.ts", 'export * as lockNs from "./lock";\n', true],
      ["viaNsHop.ts", 'import { lockNs } from "./nsHop";\n', true],
      ["starHop.ts", 'export * from "./nsHop";\n', true],
      ["viaStarNs.ts", 'import * as all from "./starHop";\nexport const n = all;\n', true],
      ["localNs.ts", 'import * as l from "./lock";\nexport { l };\n', true],
      ["viaLocalNs.ts", 'import { l } from "./localNs";\n', true],
      ["lazy.ts", 'export const later = () => import("./hop");\n', true],
      ["reader.ts", 'import { get } from "./lock";\nimport type { set } from "./lock";\n', false],
      ["other.ts", "export const x = 1;\n", false],
      ["readerNs.ts", 'import * as o from "./other";\nexport const y = o;\n', false],
      ["lazyOther.ts", 'export const later = () => import("./other");\n', false],
      // A specifier not resolved, whose literal text names the leaf: a template's parts, a `+` chain, a bare string.
      ["lazyTpl.ts", "export const later = (d: string) => import(`./${d}/lock.ts`);\n", true],
      ["lazyConcat.ts", 'export const later = (d: string) => import("./" + d + "/lock");\n', true],
      ["lazyUnresolved.ts", 'export const later = () => import("./gone/lock");\n', true],
      ["lazyTplOther.ts", "export const later = (d: string) => import(`./${d}/other`);\n", false],
      // Each branch of a conditional specifier: resolved, or else its literal text.
      ["lazyCond.ts", 'export const later = (c: boolean) => import(c ? "./other" : "./lock");\n', true],
      ["lazyNullish.ts", 'export const later = (d?: string) => import(d ?? "./hop");\n', true],
      ["lazyOr.ts", 'export const later = (d: string) => import(d || "./gone/lock");\n', true],
      ["lazyCondConcat.ts", 'export const later = (c: boolean) => import("./gone/" + (c ? "lock" : "x"));\n', true],
      ["lazyCondOther.ts", 'export const later = (c: boolean) => import(c ? "./other" : `./${c}/other`);\n', false],
      // `lock` named as a type, in a doc comment, in a comment or a string: never imported.
      ["typeOnly.ts", 'export type L = typeof import("./lock");\nlet t: import("./lock").Unknown;\n', false],
      ["docs.ts", '/** @param x {import("./lock").Set} */\nexport const f = (x: unknown) => x;\n// import("./lock")\nexport const s = \'import("./lock")\';\n', false],
    ];
    for (const [name, text] of files) writeFileSync(join(dir, "d", name), text);
    const expected = files.filter(([, , w]) => w).map(([name]) => `d/${name}`).sort();
    assert.deepEqual(importersOf(dir, join(dir, "d/lock.ts"), "set").sort(), expected);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only the shell's runtime imports `setLockState`: the App lock has one writer", () => {
  assert.deepEqual(importersOf(SRC, resolve(SRC, "shell/appLockState.ts"), "setLockState"), ["shell/BridgeRuntime.tsx"]);
});
