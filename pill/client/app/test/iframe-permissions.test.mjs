// No frame the app makes may ask for the microphone or the camera. The desktop app's permission handler
// (pill/desktop/src/permissions.rs) hears the window's own page, not which frame asks, so a frame from another origin
// given `allow="microphone"` would have the app's own microphone. Read as source: every `<iframe>` under src/, one made
// with createElement or written as markup in a string too, its `allow` a plain string that names neither.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const HELD = /microphone|camera/i;

/**
 * What is wrong with the frames in a source, and how many it makes. A frame's `allow` must be readable here: a plain
 * string, never a computed value or a spread that could carry one. Anywhere in a file that makes a frame, `allow` set
 * by `setAttribute` or by property is held to the same.
 */
function frames(name, text) {
  const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, /\.[jt]sx$/.test(name) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const bad = [];
  let made = 0;
  const sets = [];
  const plain = (e) => (e && ts.isJsxExpression(e) ? plain(e.expression) : e && ts.isStringLiteralLike(e) ? e.text : null);
  const at = (node, why) => bad.push(`${name}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${why}`);
  const hold = (node, value) => {
    const allow = plain(value);
    if (allow === null) at(node, "a frame's allow is not a plain string");
    else if (HELD.test(allow)) at(node, `a frame is given ${allow}`);
  };
  const visit = (node) => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText() === "iframe") {
      made++;
      for (const a of node.attributes.properties) {
        if (ts.isJsxSpreadAttribute(a)) at(a, "a frame's attributes are spread: its allow cannot be read");
        else if (/^(?:attr:|prop:)?allow$/i.test(a.name.getText())) hold(a, a.initializer);
      }
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const [first, second] = node.arguments;
      const called = node.expression.name.text;
      if (/^createElement(NS)?$/.test(called) && node.arguments.some((a) => plain(a)?.toLowerCase() === "iframe")) made++;
      if (called === "setAttribute" && plain(first)?.toLowerCase() === "allow") sets.push([node, second]);
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left) && node.left.name.text === "allow") sets.push([node, node.right]);
    // Markup in a string or a template: `<iframe allow="…">` for an innerHTML or a srcdoc.
    if ((ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) && /<iframe\b[^>]*\ballow\s*=[^>]*(?:microphone|camera)/i.test(node.getText())) at(node, "a frame in markup is given the microphone or the camera");
    ts.forEachChild(node, visit);
  };
  visit(file);
  if (made > 0) for (const [node, value] of sets) hold(node, value);
  return { made, bad };
}

test("no frame under src/ is given the microphone or the camera", () => {
  const sources = readdirSync(SRC, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && /\.[jt]sx?$/.test(e.name));
  const makers = [];
  const bad = [];
  for (const e of sources) {
    const path = join(e.parentPath, e.name);
    const text = readFileSync(path, "utf8");
    if (!/iframe/i.test(text)) continue;
    const found = frames(relative(SRC, path), text);
    if (found.made > 0) makers.push(relative(SRC, path));
    bad.push(...found.bad);
  }
  // The scan sees both ways the app makes one.
  for (const known of ["viz/HtmlView.tsx", "sidebar-pages/sandbox.ts"]) assert.ok(makers.includes(known), `${known} makes a frame: found ${makers.join(", ")}`);
  assert.deepEqual(bad, []);
});

test("the scan catches a frame given either, however it is written", () => {
  const refused = [
    `<iframe allow="microphone" />`,
    `<iframe allow="autoplay; Camera 'src'"></iframe>`,
    `<iframe allow={"clipboard-read; microphone *"} />`,
    "<iframe allow={`camera`} />",
    `<iframe attr:allow="microphone" />`,
    `<iframe allow={policy()} />`,
    `<iframe allow={on ? "camera" : ""} />`,
    `<iframe {...rest} />`,
    `const f = document.createElement("iframe"); f.setAttribute("allow", "microphone");`,
    `const f = document.createElement("iframe"); f.allow = "camera";`,
    `const f = document.createElement("iframe"); f.allow = policy;`,
    `el.innerHTML = '<iframe src="x" allow="microphone"></iframe>';`,
    "el.innerHTML = `<iframe src='${src}' allow='autoplay; camera'></iframe>`;",
  ];
  for (const text of refused) assert.equal(frames("x.tsx", text).bad.length, 1, text);
  const fine = [`<iframe src="x" />`, `<iframe allow="autoplay; clipboard-read; clipboard-write" />`, `const f = document.createElement("iframe"); f.setAttribute("allow", "");`, `<video allow="microphone" />`, `o.allow = x;`];
  for (const text of fine) assert.deepEqual(frames("x.tsx", text).bad, [], text);
});
