// The Wiki names what it holds a doc (the locked glossary: Wiki, Wiki doc; in the Wiki itself doc, docs, Docs, New doc,
// Edit doc, Search docs, About this doc, On this doc). No word the Wiki shows or says to a screen reader calls one a
// page any more. Read from the sources themselves (every file under src/wiki, subfolders too), string by string
// (comments aside), so a page coming back fails here.
//
// A bare "page" / "pages" is let through only where it is code no one reads: the `aria-current` token, a type (`"page" |
// "playbook"`), a record's `kind` (`kind: "page"`, `x.kind === "page"`), the surface a file opens over (the Deliverable
// Overlay's `context: "page"`, `deliverables/overlayStore.ts` `OverlayContext`), what is being made (`making() === "page"`,
// `startNew("page")`, `setMaking("page")`) and an object's key. Anywhere else, as a label, an attribute or a count word
// (`n === 1 ? "page" : "pages"`), it fails. Kept besides: `wiki_page`, the `wk-pages` / `wk-pagesheet` classes and the
// palette snippet's `Page background` (a CSS canvas token's sample, not the Wiki's own word). The Mermaid frame's own
// script (`diagramFrame.ts`, `framePage`'s `bridge`) is code run in the frame, so it alone is passed over.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { load } from "./ts.mjs";
import { asEnglish } from "./i18n-english.mjs";

const WIKI = resolve(dirname(fileURLToPath(import.meta.url)), "../src/wiki");
const PAGE = /\bpages?\b/i;

/** Every .ts / .tsx file under `dir`, subfolders included, as paths relative to src/wiki. */
function sources(dir = WIKI) {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? sources(resolve(dir, e.name)) : /\.tsx?$/.test(e.name) ? [relative(WIKI, resolve(dir, e.name))] : []))
    .sort();
}

/** What a string may hold beside a page that is no word: classes, selectors and the palette's sample. */
const KEPT = [/\bwk-pages(heet)?\b/g, /Page background/g];

/** The keys whose value is a token only code reads: a record's kind, the surface the Deliverable Overlay opens over. */
const TOKEN_KEYS = new Set(["kind", "context"]);

/** The calls whose first argument names what is being made, never a word shown. */
const MAKING = new Set(["startNew", "setMaking"]);

/** A node with the `as const`, parentheses or `satisfies` round it taken off: what it stands in. */
function outer(node) {
  let n = node;
  while (n.parent && (ts.isAsExpression(n.parent) || ts.isParenthesizedExpression(n.parent) || ts.isSatisfiesExpression(n.parent))) n = n.parent;
  return n;
}

const nameOf = (n) => (n && (ts.isIdentifier(n) || ts.isStringLiteral(n)) ? n.text : "");

/** Whether an expression reads a kind or what is being made: `x.kind`, `x?.kind`, `kind`, `making()`. */
function readsKind(e) {
  if (!e) return false;
  if (ts.isPropertyAccessExpression(e)) return e.name.text === "kind";
  if (ts.isIdentifier(e)) return e.text === "kind";
  if (ts.isCallExpression(e) && ts.isIdentifier(e.expression)) return e.expression.text === "making";
  return false;
}

const EQUALS = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken]);

/** A bare `page` / `pages` in a place only code reads (see the head of this file). */
function bareKept(node, text) {
  if (!/^pages?$/.test(text)) return false;
  const at = outer(node);
  const up = at.parent;
  if (!up) return false;
  // A type: `"page" | "playbook"`, `Pick<F, "pages" | "folders">`.
  if (ts.isLiteralTypeNode(up)) return true;
  // An object's key: `{ "page": … }`.
  if (ts.isPropertyAssignment(up) && up.name === at) return true;
  // A record's kind, or the surface a file opens over: `{ kind: "page" }`, `{ context: "page" }`.
  if (ts.isPropertyAssignment(up) && up.initializer === at) return TOKEN_KEYS.has(nameOf(up.name));
  // A kind, or what is being made, compared: `x.kind === "page"`, `making() === "page"`.
  if (ts.isBinaryExpression(up) && EQUALS.has(up.operatorToken.kind)) return readsKind(up.left === at ? up.right : up.left);
  // What is being made, passed on: `startNew("page", …)`, `setMaking("page")`.
  if (ts.isCallExpression(up) && up.arguments[0] === at && ts.isIdentifier(up.expression)) return MAKING.has(up.expression.text);
  // The WAI-ARIA token: `aria-current="page"`, `aria-current={on ? "page" : undefined}`.
  let a = up;
  while (a && (ts.isConditionalExpression(a) || ts.isJsxExpression(a) || ts.isParenthesizedExpression(a))) a = a.parent;
  if (a && ts.isJsxAttribute(a) && nameOf(a.name) === "aria-current") return text === "page";
  return false;
}

/** Code passed over whole: the Mermaid frame's own script, run in the frame and never shown. */
const skipped = (file, n) => file === "diagramFrame.ts" && ts.isVariableDeclaration(n) && nameOf(n.name) === "bridge";

/** The strings in a source that call a doc a page: `[{ line, text }]`, comments and imports aside. */
function pageWords(file, text) {
  const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out = [];
  const visit = (n) => {
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n) || skipped(file, n)) return;
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n) || ts.isJsxText(n)) {
      const said = n.text;
      if (!bareKept(n, said) && PAGE.test(KEPT.reduce((s, re) => s.replace(re, ""), said))) out.push({ line: src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1, text: said.trim() });
    }
    ts.forEachChild(n, visit);
  };
  visit(src);
  return out;
}

test("the check itself: page as a word fails, page as code passes", () => {
  const caught = (code, file = "x.tsx") => pageWords(file, code).map((w) => w.text);
  // Words: each one fails.
  assert.deepEqual(caught(`const a = { label: "page" };`), ["page"], "a label");
  assert.deepEqual(caught(`const b = <nav aria-label="pages" />;`), ["pages"], "an aria-label");
  assert.deepEqual(caught("const c = (n: number) => `${n} ${n === 1 ? \"page\" : \"pages\"}`;"), ["page", "pages"], "a count word by a ternary");
  assert.deepEqual(caught(`const d = plural(3, "page");`), ["page"], "plural's noun");
  assert.deepEqual(caught(`const e = <p>No pages yet</p>;`), ["No pages yet"], "JSX text");
  assert.deepEqual(caught(`const f = <b title="Page" />;`), ["Page"], "a title");
  assert.deepEqual(caught(`const g = <b aria-current="pages" />;`), ["pages"], "aria-current only takes the token");
  assert.deepEqual(caught(`const g2 = { context: "page", backLabel: "Back to the page" };`), ["Back to the page"], "context's token alone, not the words beside it");
  assert.deepEqual(caught(`const g3 = { context: "the page" };`), ["the page"], "context takes the bare token only");
  // Code: each one passes.
  const code = [
    `type K = "page" | "playbook";`,
    `const h = { kind: "page" as const, page: 1 };`,
    `const i = (t: { kind: string }) => t.kind === "page" || t?.kind !== "pages";`,
    `const j = () => making() === "page";`,
    `startNew("page", "", f); setMaking("page");`,
    `const k = { "page": 1 };`,
    `openDeliverableOverlay({ target, context: "page", backLabel: "Back" });`,
    `const l = <a aria-current={on ? "page" : undefined} />;`,
    `const m = <a aria-current="page" class="wk-ib wk-pages" />;`,
    `const n = { body: "Paper #F4F4F1 --paper | Page background", wire: "wiki_page" };`,
  ].join("\n");
  assert.deepEqual(caught(code), []);
  // The Mermaid frame's script is passed over in diagramFrame.ts alone, and nothing else there.
  const frame = "export function framePage() { const bridge = `// another page`; return `<p>page</p>`; }";
  assert.deepEqual(caught(frame, "diagramFrame.ts"), ["<p>page</p>"]);
  assert.deepEqual(caught(frame, "Other.ts"), ["// another page", "<p>page</p>"]);
});

test("no string in the Wiki's sources calls a doc a page", () => {
  const files = sources();
  assert.ok(files.includes("Wiki.tsx") && files.includes("words.ts") && files.includes("diagramFrame.ts"), `read: ${files.join(", ")}`);
  // The words themselves are the wiki catalog's; what is left in the sources is read as before.
  const catalog = pageWords("wiki.ts", readFileSync(resolve(WIKI, "../i18n/catalogs/en/wiki.ts"), "utf8")).map((w) => `catalog:${w.line}: ${JSON.stringify(w.text)}`);
  const found = files.flatMap((file) => pageWords(file, readFileSync(resolve(WIKI, file), "utf8")).map((w) => `${file}:${w.line}: ${JSON.stringify(w.text)}`)).concat(catalog);
  assert.deepEqual(found, [], `page wording left in src/wiki:\n${found.join("\n")}`);
});

test("the kept tokens are still there, untouched", () => {
  const read = (f) => asEnglish(readFileSync(resolve(WIKI, f), "utf8"));
  const all = sources().map(read).join("\n");
  const wiki = read("Wiki.tsx");
  assert.match(wiki, /aria-current=\{props\.current \? "page" : undefined\}/);
  // Each kept class beside its new name, on its own line, in any order.
  assert.match(wiki, /<button\b(?=[^\n]*\bclass="wk-ib wk-pages")(?=[^\n]*\baria-label="Docs")/, "the Docs button keeps its class");
  assert.match(wiki, /<Sheet\b(?=[^\n]*\bclass="wk-pagesheet")(?=[^\n]*\btitle="Docs")/, "the Docs sheet keeps its class");
  assert.match(wiki, /"New playbook"/);
  assert.match(all, /kind: "page"/, "a record's kind");
  assert.match(all, /\bwiki_page\b/, "the wire name");
  assert.match(read("editing.ts"), /--paper \| \$\{"Page background"\}/);
});

test("the words the Wiki builds count and name docs", async () => {
  const W = await load("wiki/words");
  const E = await load("wiki/editing");
  const said = [
    W.holdsWords({ pages: 1, folders: 0 }),
    W.holdsWords({ pages: 3, folders: 1 }),
    W.holdsWords({ pages: 0, folders: 0 }),
    W.pickerTitle(true, 4),
    W.madeWords("Ops", false),
    W.madeWords("Ops", true),
    W.moveToast(false, "x"),
    W.moveToast(false, "x", true),
    W.searchWiki([], "zzz").status,
    E.NOT_A_PICTURE(),
    E.linkSnippet().text,
  ];
  assert.deepEqual(said, [
    "1 doc",
    "3 docs, 1 sub-wiki",
    "No docs yet",
    "Move 4 docs to",
    "Ops is made when the doc moves in.",
    "Ops is made when the docs move in.",
    "The doc did not move",
    "The docs did not move",
    "No docs match.",
    "Only PNG, JPEG, WebP, GIF, AVIF or SVG pictures can go in a doc",
    "[[doc]]",
  ]);
  for (const s of said) assert.doesNotMatch(s, PAGE, s);
});
