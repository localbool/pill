// Solid 2's enumerated `draggable` and `spellcheck`, read from the files' syntax trees.
//
// Under solid-js 2.0.0 a boolean JSX value is an attribute's presence: `false` drops it, `true` writes it empty. But
// `draggable` and `spellcheck` are enumerated attributes, not boolean ones, and the two read an empty value apart:
// - `draggable`: absent and `""` are both its default, "auto", under which an <img> or a link is natively draggable,
//   so `<img draggable={false}>` renders no attribute at all and stays draggable (itm_01MA4ZG1BJ5KJWCGGTJNKSZWFZ:
//   `{attr: null, draggable: true}`). Solid 2 types it `"true" | "false"` (@solidjs/web/types/jsx.d.ts:972).
// - `spellcheck`: absent is the browser's default, which checks inputs, textareas and contenteditable text, so
//   `<input spellcheck={false}>` underlines a token or a path as a typo (itm_01MA7YN8AGYXM171PJZEEMR7F9). But HTML
//   reads `spellcheck=""` as the True state, not the default, and Solid 2 types it to accept the empty value
//   (`EnumeratedPseudoBoolean | EnumeratedAcceptsEmpty`, jsx.d.ts:998), so `spellcheck={true}`, a bare `spellcheck`
//   and `spellcheck=""` do turn checking on. They are flagged all the same, as a house rule: one spelling, the
//   string, for both names, so a reader never has to know which empty value means what.
// Only the strings pass: `="false"`, `="true"`, or an expression that can only give one
// (`={editing() ? "false" : "true"}`).
//
// The ratchet, for each of the two names, on each file's TypeScript syntax tree (so strings, comments, `>` in
// attribute values and `//` in URLs never confuse it):
// - a JSX attribute is a "true"/"false" string, or a `{…}` expression whose every outcome is one (a string literal,
//   parenthesised, `as const`, or a ternary of such); a bare attribute or anything else is a misuse;
// - an object spread onto an element, straight or through a condition (`{...{ draggable: x }}`,
//   `{...(c() && { draggable: x })}`, `{...(c() ? { spellcheck: x } : {})}`), holds to the same rule;
// - any other object literal never gives either name a boolean, nor a shorthand (`{ spellcheck }`, whose value the
//   tree cannot see): such objects are props spread or merged onto elements. A boolean is `true`, `false`, `!x`, a
//   comparison (`===`, `!==`, `==`, `!=`, `<`, `<=`, `>`, `>=`, `instanceof`, `in`), an `&&`/`||`/`??` with a
//   boolean side, or a ternary with a boolean branch;
// - a getter (`merge(props, { get spellcheck() { return x } })`, Solid's reactive-props idiom) is read by what it
//   returns, each `return` of its own body held to the rule its object is under;
// - a name may be written plain, quoted, or as a computed literal key (`{ ["spellcheck"]: x }`); a computed key the
//   tree cannot read (`{ [k]: x }`, or `{ [spellcheck]: x }`, whose name is whatever the variable holds) is left alone.
// A type's `draggable: false`, a `data-draggable`, a destructuring (`const { spellcheck } = props`,
// `({ draggable } = p)`), a class's getter, and a DOM write (`el.draggable = false`, `el.spellcheck = false`: the
// properties take a boolean) are left alone.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(APP, "src");

const KINDS = { ".tsx": ts.ScriptKind.TSX, ".jsx": ts.ScriptKind.JSX, ".ts": ts.ScriptKind.TS };

/** Every .tsx/.ts/.jsx file under `dir` (tests aside). */
function sources(dir, out = []) {
  for (const n of readdirSync(dir)) {
    if (n === "node_modules" || n === "dist" || n.startsWith(".")) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (extname(n) in KINDS && !/\.test\.[jt]sx?$/.test(n)) out.push(p);
  }
  return out;
}

/** Past parentheses and `as`/`satisfies`/`!` wrappers, which change no value. */
function bare(e) {
  while (e && (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e))) e = e.expression;
  return e;
}

/** `e` can only be the string "true" or "false". */
function enumerated(e) {
  e = bare(e);
  if (!e) return false;
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text === "true" || e.text === "false";
  if (ts.isConditionalExpression(e)) return enumerated(e.whenTrue) && enumerated(e.whenFalse);
  return false;
}

const COMPARISONS = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
  ts.SyntaxKind.InstanceOfKeyword,
  ts.SyntaxKind.InKeyword,
]);
const LOGICAL = new Set([ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken]);

/** `e` can be a boolean: `true`, `false`, `!x`, a comparison, an `&&`/`||`/`??` with such a side, or a ternary with such a branch. */
function boolish(e) {
  e = bare(e);
  if (!e) return false;
  if (e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword) return true;
  if (ts.isPrefixUnaryExpression(e)) return e.operator === ts.SyntaxKind.ExclamationToken;
  if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind;
    if (COMPARISONS.has(op)) return true;
    if (LOGICAL.has(op)) return boolish(e.left) || boolish(e.right);
    return false;
  }
  if (ts.isConditionalExpression(e)) return boolish(e.whenTrue) || boolish(e.whenFalse);
  return false;
}

/**
 * A property's name as written, when it is a plain one or a computed literal (`["spellcheck"]`). A computed
 * identifier (`[spellcheck]`) names whatever the variable holds, not "spellcheck", so it gives no name.
 */
function nameOf(n) {
  if (n && ts.isComputedPropertyName(n)) {
    const k = bare(n.expression);
    return k && (ts.isStringLiteral(k) || ts.isNoSubstitutionTemplateLiteral(k)) ? k.text : undefined;
  }
  return n && (ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? n.text : undefined;
}

/** Past parentheses and type wrappers, up to the node that holds the expression. */
function holder(node) {
  let p = node.parent;
  while (p && (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isSatisfiesExpression(p))) p = p.parent;
  return p;
}

/**
 * The object literal is spread onto a JSX element, straight or as one outcome of a condition:
 * `<img {...{ … }} />`, `<img {...(c() && { … })} />`, `<img {...(c() ? { … } : {})} />`.
 */
function spreadOnElement(obj) {
  for (let n = obj; ; ) {
    const p = holder(n);
    if (!p) return false;
    if (ts.isJsxSpreadAttribute(p)) return true;
    if (ts.isConditionalExpression(p) && bare(p.condition) !== n) n = p;
    else if (ts.isBinaryExpression(p) && LOGICAL.has(p.operatorToken.kind)) n = p;
    else return false;
  }
}

/** The `return` statements of a function's own body, not of the functions or classes inside it. */
function returnsOf(body) {
  const out = [];
  const walk = (n) => {
    if (ts.isFunctionLike(n) || ts.isClassLike(n)) return;
    if (ts.isReturnStatement(n)) out.push(n);
    ts.forEachChild(n, walk);
  };
  if (body) ts.forEachChild(body, walk);
  return out;
}

/**
 * Every way through the statement ends in a `return` or a `throw`: it is one, a block whose last statement does, or
 * an `if` with an `else` whose branches both do. Anything else (a loop, a `switch`, a `try`) is read as falling off
 * the end, which a strict getter is held to: it may say so with a last `return`.
 */
function exits(s) {
  if (!s) return false;
  if (ts.isReturnStatement(s) || ts.isThrowStatement(s)) return true;
  if (ts.isBlock(s)) return exits(s.statements[s.statements.length - 1]);
  if (ts.isIfStatement(s)) return exits(s.thenStatement) && exits(s.elseStatement);
  return false;
}

/** The object literal is a destructuring target, not a value: `({ a } = p)`, `for ({ a } of ps)`, or nested in one. */
function destructuring(obj) {
  for (let n = obj; ; ) {
    const p = holder(n);
    if (!p) return false;
    if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken) return bare(p.left) === n;
    if (ts.isForOfStatement(p) || ts.isForInStatement(p)) return bare(p.initializer) === n;
    // Nested: `({ a: { b } } = p)`, `[{ b }] = ps`.
    if (ts.isPropertyAssignment(p) && bare(p.initializer) === n) n = p.parent;
    else if (ts.isArrayLiteralExpression(p)) n = p;
    else return false;
  }
}

/** The enumerated attributes Solid 2 would drop or empty when handed a boolean. */
export const ENUMERATED = ["draggable", "spellcheck"];

/** Every place in `text` a `draggable` or `spellcheck` would render no attribute or an empty one: `{ line, what }`. */
export function enumeratedMisuses(text, file = "snippet.tsx") {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, KINDS[extname(file)] ?? ts.ScriptKind.TSX);
  const found = [];
  const at = (node, what) => found.push({ line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, what: what.replace(/\s+/g, " ") });
  const visit = (node) => {
    if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && ENUMERATED.includes(node.name.text)) {
      const init = node.initializer;
      if (!init) at(node, `${node.name.text} (shorthand)`);
      else if (ts.isStringLiteral(init)) {
        if (!enumerated(init)) at(node, node.getText(sf));
      } else if (!ts.isJsxExpression(init) || !enumerated(init.expression)) at(node, node.getText(sf));
    } else if (ts.isObjectLiteralExpression(node) && !destructuring(node)) {
      const strict = spreadOnElement(node);
      for (const p of node.properties) {
        if (ts.isShorthandPropertyAssignment(p) && ENUMERATED.includes(p.name.text)) {
          at(p, strict ? `{ ${p.getText(sf)} } spread onto an element` : `{ ${p.getText(sf)} } (shorthand)`);
        } else if (ts.isPropertyAssignment(p) && ENUMERATED.includes(nameOf(p.name))) {
          if (strict ? !enumerated(p.initializer) : boolish(p.initializer)) at(p, strict ? `{ ${p.getText(sf)} } spread onto an element` : p.getText(sf));
        } else if (ts.isGetAccessorDeclaration(p) && ENUMERATED.includes(nameOf(p.name))) {
          // Spread onto an element, every outcome must be a string: a bare `return;` or falling off the end gives
          // `undefined`, no attribute. Elsewhere, no `return` may give a boolean.
          const rs = returnsOf(p.body);
          const wrong = strict
            ? !rs.length
              ? p
              : (rs.find((r) => !enumerated(r.expression)) ?? (exits(p.body) ? undefined : p.body))
            : rs.find((r) => boolish(r.expression));
          if (wrong) {
            const how = wrong === p ? "no return" : wrong === p.body ? "… falls off the end" : wrong.getText(sf);
            const what = `get ${p.name.getText(sf)}() { ${how} }`;
            at(wrong, strict ? `{ ${what} } spread onto an element` : what);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

test("the matcher catches each way to lose the attribute, and passes the strings", () => {
  const bad = [
    `const a = <img src={u()} draggable={false} />;`,
    `const a = <img src={u()} draggable={true} />;`,
    `const a = <img src={u()} draggable={ false } />;`,
    `const a = <img src={u()}\n  draggable={false}\n/>;`,
    `const a = <img src={u()} draggable={!editing()} />;`,
    `const a = <img src={u()} draggable={x ? "false" : true} />;`,
    `const a = <img src={u()} draggable={mode()} />;`,
    `const a = <img src={u()} draggable="" />;`,
    `const a = <img src={u()} draggable />;`,
    `const a = <a href="#" draggable>x</a>;`,
    `const a = <img draggable alt="" />;`,
    `const a = <img onError={() => x()} draggable />;`,
    `const a = <img alt="a > b" draggable />;`,
    `const a = <img draggable hidden />;`,
    `const a = <img draggable {...rest} />;`,
    `const a = <input accept="image/*" />;\nconst b = <img draggable={false} />;`,
    `const u = "a//b";\nconst b = <img src={u} draggable={false} />;`,
    `const a = <img {...{ draggable: !x }} />;`,
    `const a = <img {...{ draggable: false }} />;`,
    `const a = <img {...{ draggable }} />;`,
    `const p = { draggable: false };`,
    `const p = { draggable: !editing() };`,
    // M1: comparisons and logical operators give a boolean too.
    `const p = { draggable: a === b };`,
    `const p = { draggable: a !== b };`,
    `const p = { draggable: n >= 2 };`,
    `const p = { draggable: t instanceof HTMLImageElement };`,
    `const p = { draggable: "x" in o };`,
    `const p = { draggable: x && !y };`,
    `const p = { draggable: x || a == b };`,
    `const p = { draggable: x ?? false };`,
    `const p = { draggable: x ? a >= b : "false" };`,
    `const a = <img {...{ draggable: a === b }} />;`,
    // A shorthand's value is out of the tree's sight, so it is never trusted.
    `const p = { draggable };`,
    `const p = { src, draggable, alt };`,
    // spellcheck, by the same rules.
    `const a = <input spellcheck={false} />;`,
    `const a = <textarea spellcheck={true} />;`,
    `const a = <div contenteditable="true" spellcheck={!props.code} />;`,
    `const a = <input spellcheck={a === b} />;`,
    `const a = <input spellcheck={mode()} />;`,
    `const a = <input spellcheck="" />;`,
    `const a = <input spellcheck="off" />;`,
    `const a = <input spellcheck />;`,
    `const a = <input {...{ spellcheck: false }} />;`,
    `const a = <input {...{ spellcheck }} />;`,
    `const p = { spellcheck: false };`,
    `const p = { "spellcheck": false };`,
    `const p = { spellcheck: a !== b };`,
    `const p = { spellcheck: x && !y };`,
    `const p = { spellcheck };`,
    `const p = { ...rest, spellcheck };`,
    // N1: a getter is read by what it returns (Solid's `merge(props, { get x() {…} })`).
    `const p = merge(props, { get spellcheck() { return false; } });`,
    `const p = { get draggable() { return !editing(); } };`,
    `const p = { get spellcheck() { if (code()) return "false"; return a === b; } };`,
    `const a = <input {...{ get spellcheck() { return mode(); } }} />;`,
    `const a = <img {...{ get draggable() { if (x) return "false"; return; } }} />;`,
    `const a = <img {...{ get draggable() {} }} />;`,
    // m2: spread onto an element, a getter that can fall off the end gives `undefined` there.
    `const a = <img {...{ get draggable() { if (x) return "false"; } }} />;`,
    `const a = <img {...{ get draggable() { if (x) { return "false"; } else if (y) return "true"; } }} />;`,
    `const a = <input {...{ get spellcheck() { for (const s of xs) return "false"; } }} />;`,
    // N1: a conditional spread onto an element is spread onto it.
    `const a = <img {...(c() && { draggable: x })} />;`,
    `const a = <img {...(c() ? { draggable: false } : {})} />;`,
    `const a = <img {...(c() ? {} : { draggable: mode() })} />;`,
    `const a = <input {...(c() || { spellcheck: mode() })} />;`,
    `const a = <input {...(c() ?? ({ spellcheck: "" }))} />;`,
    `const a = <img {...(a() && (b() ? { draggable: x } : {}))} />;`,
    // N1: a computed literal key names the attribute as plainly as a written one.
    `const p = { ["spellcheck"]: false };`,
    `const p = { ["draggable"]: !x };`,
    "const p = { [`spellcheck`]: a === b };",
    `const a = <input {...{ ["spellcheck"]: mode() }} />;`,
    `const p = { get ["spellcheck"]() { return false; } };`,
  ];
  for (const s of bad) assert.equal(enumeratedMisuses(s).length, 1, `caught exactly once: ${s}`);
  assert.deepEqual(enumeratedMisuses(`const n = 1;\nconst a = <img\n  src={u()}\n  draggable={false}\n/>;`), [{ line: 4, what: "draggable={false}" }]);
  assert.deepEqual(enumeratedMisuses(`const n = 1;\nconst a = <input\n  spellcheck={false}\n/>;`), [{ line: 3, what: "spellcheck={false}" }]);
  assert.deepEqual(enumeratedMisuses(`const p = {\n  draggable: a === b,\n};`), [{ line: 2, what: "draggable: a === b" }]);
  assert.deepEqual(enumeratedMisuses(`const p = { spellcheck };`), [{ line: 1, what: "{ spellcheck } (shorthand)" }]);
  assert.deepEqual(enumeratedMisuses(`const p = merge(props, {
  get spellcheck() {
    return false;
  },
});`), [
    { line: 3, what: "get spellcheck() { return false; }" },
  ]);
  assert.deepEqual(enumeratedMisuses(`const a = <img {...(c() && { draggable: x })} />;`), [{ line: 1, what: "{ draggable: x } spread onto an element" }]);
  assert.deepEqual(enumeratedMisuses(`const p = { ["spellcheck"]: false };`), [{ line: 1, what: `["spellcheck"]: false` }]);
  assert.deepEqual(enumeratedMisuses(`const a = <img {...{\n  get draggable() {\n    if (x) return "false";\n  },\n}} />;`), [
    { line: 2, what: `{ get draggable() { … falls off the end } } spread onto an element` },
  ]);
  assert.equal(enumeratedMisuses(`const a = <input spellcheck={false} draggable={false} />;`).length, 2, "both names, each once");
  const good = [
    `const a = <img src={u()} draggable="false" />;`,
    `const a = <li draggable="true">x</li>;`,
    `const a = <li draggable={editing() ? "false" : "true"}>x</li>;`,
    `const a = <li draggable={editing() || !!sweep() ? "false" : "true"}>x</li>;`,
    `const a = <img draggable={("false")} />;`,
    `const a = <img {...{ draggable: "false" }} />;`,
    `const a = <div data-draggable={false} />;`,
    `const a = <img {...rest} />;`,
    `type T = { draggable: false };`,
    `interface P { draggable: boolean }`,
    `const s = "<img draggable={false} />";`,
    "const s = `<img draggable={false} />`;",
    `const p = { draggable: "true" as const };`,
    `(e.currentTarget as HTMLElement).draggable = false;`,
    `row.draggable = true;`,
    `el.draggable = e.button === 0 && !e.altKey;`,
    `// <img draggable={false}> renders no attribute`,
    `/* draggable={false} */`,
    `/** the nearest draggable row stops being one */`,
    `const a = <p>a draggable row</p>;`,
    // Values the tree cannot read as a boolean: an opaque call, or an `&&` whose sides it cannot read as one (though
    // at run time `mode()` might give `false`, and `x && "false"` gives `x` when `x` is falsy). Props objects are
    // flagged only for a value the tree can see is boolean; spread onto an element, they would be misuses.
    `const p = { draggable: mode() };`,
    `const p = { draggable: x && "false" };`,
    `const p = { draggable: a + b };`,
    // Destructuring reads the names; it writes no attribute.
    `const { draggable, spellcheck } = props;`,
    `function f({ spellcheck }) { return spellcheck; }`,
    `({ draggable } = p);`,
    `({ a: { spellcheck } } = p);`,
    `[{ draggable }] = ps;`,
    `for ({ spellcheck } of ps) {}`,
    // spellcheck, by the same rules.
    `const a = <input spellcheck="false" />;`,
    `const a = <textarea spellcheck="true" />;`,
    `const a = <textarea spellcheck={props.code ? "false" : "true"} />;`,
    `const a = <input {...{ spellcheck: "false" }} />;`,
    `const p = { spellcheck: "false" as const };`,
    `const a = <input data-spellcheck={false} />;`,
    `type T = { spellcheck?: boolean };`,
    `el.spellcheck = false;`,
    `input.spellcheck = a === b;`,
    `t.setAttribute("spellcheck", "false");`,
    `// <input spellcheck={false}> renders no attribute`,
    // N1: getters that give only strings, or are not in an object literal.
    `const p = merge(props, { get spellcheck() { return "false" as const; } });`,
    `const p = { get draggable() { return editing() ? "false" : "true"; } };`,
    `const p = { get spellcheck() { return mode(); } };`,
    `const a = <input {...{ get spellcheck() { return "false"; } }} />;`,
    `const a = <img {...{ get draggable() { if (x) return "true"; return "false"; } }} />;`,
    `const a = <img {...{ get draggable() { if (x) return "true"; else return "false"; } }} />;`,
    `const a = <img {...{ get draggable() { if (x) { return "true"; } else { throw new Error("x"); } } }} />;`,
    // m2: only a getter spread onto an element is held to its end; elsewhere it may give `undefined`.
    `const p = { get spellcheck() { if (x) return "false"; } };`,
    `const p = { get spellcheck() { const f = () => false; [1].map(function () { return true; }); return "false"; } };`,
    `const p = { set spellcheck(v) { s = false; } };`,
    `const p = { spellcheck() { return false; } };`,
    `class C { get spellcheck() { return false; } }`,
    `const p = { get dataSpellcheck() { return false; } };`,
    // N1: conditional spreads whose objects give only strings, and conditions that are not what is spread.
    `const a = <img {...(c() && { draggable: "false" })} />;`,
    `const a = <img {...(c() ? { draggable: "false" } : { draggable: "true" })} />;`,
    `const a = <input {...(c() || { spellcheck: "true" })} />;`,
    `const a = <img {...(c() ? rest : {})} />;`,
    `const p = c() && { draggable: mode() };`,
    `const a = <img {...f({ draggable: mode() })} />;`,
    // N1: computed keys with a string, or a key the tree cannot read.
    `const p = { ["spellcheck"]: "false" };`,
    `const a = <input {...{ ["spellcheck"]: "false" }} />;`,
    `const p = { [k]: false };`,
    // m1: a computed identifier names whatever the variable holds, not the attribute.
    `const p = { [spellcheck]: false };`,
    `const p = { [draggable]: !x };`,
    `const a = <input {...{ [spellcheck]: mode() }} />;`,
    `const p = { [ENUMERATED[0]]: false };`,
    `const p = { ["data-spellcheck"]: false };`,
    "const p = { [`spell${x}`]: false };",
  ];
  for (const s of good) assert.deepEqual(enumeratedMisuses(s), [], `passed: ${s}`);
  // A .ts file parses as TypeScript, where `<T>x` is a cast, not an element.
  assert.deepEqual(enumeratedMisuses(`const n = <number>x;\nel.draggable = false;`, "x.ts"), []);
  assert.equal(enumeratedMisuses(`const p = { draggable: true };`, "x.ts").length, 1);
  assert.equal(enumeratedMisuses(`const p = { spellcheck: false };`, "x.ts").length, 1);
});

test("no file under src writes draggable or spellcheck as a boolean (Solid 2 drops it)", () => {
  const files = sources(SRC);
  assert.ok(files.length > 100, `read the app's sources (${files.length} files)`);
  const misuses = files.flatMap((p) => {
    const text = readFileSync(p, "utf8");
    return enumeratedMisuses(text, p).map((f) => `${relative(APP, p)}:${f.line}  ${f.what}`);
  });
  assert.deepEqual(misuses, [], `draggable and spellcheck must be the string "true" or "false" under Solid 2:\n  ${misuses.join("\n  ")}`);
});
