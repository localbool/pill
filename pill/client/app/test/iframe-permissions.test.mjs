// No frame the app makes may ask for the microphone or the camera. The desktop app's permission handler
// (pill/desktop/src/permissions.rs) hears the window's own page, not which frame asks, so a frame from another origin
// given `allow="microphone"` would have the app's own microphone. Read as source, every script under src/. A frame is
// an `<iframe>` or a `<Dynamic component="iframe">`, one made with createElement, or one written as markup in a string
// or a template; its `allow` must be a plain string that names neither, by attribute, setAttribute, property
// (`f.allow`, `f["allow"]`) or a literal `{ allow }` given to createElement or Object.assign.
//
// Not seen: what only running it tells. A tag, a property or an attribute named by a variable (`f[key] = ...`), an
// object built elsewhere (`Object.assign(f, attrs)`), markup joined from an array, or `allow` set in a file that makes
// no frame itself.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(APP, "src");
const HELD = /microphone|camera/i;

// The files that make a frame. Each by its whole path: the merge train runs this test before a change to one merges
// because its `src/...` path is written here (planVerification in pill/scripts/pill-merge-train.mjs). Add a new one.
const MAKERS = [
  "src/chat/InAppCard.tsx",
  "src/deliverables/adapters/ProviderAdapter.tsx",
  "src/sidebar-pages/sandbox.ts",
  "src/thread/LiveSessionPreview.tsx",
  "src/viz/HtmlView.tsx",
  "src/wiki/Mermaid.tsx",
];

/** Stands in markup for what is computed: `${...}`, or a joined part that is no string. */
const COMPUTED = "\0";

/** The attributes of each `<iframe` in `markup`, as [name, value] pairs: read as HTML does, a quoted `>` in its value. */
function markupFrames(markup) {
  return [...markup.matchAll(/<iframe(?=[\s/>\0]|$)/gi)].map((tag) => {
    const attrs = [];
    const attr = /[\s/]*([^\s/>=]+)(?:\s*=\s*(?:"([^"]*)"?|'([^']*)'?|([^\s>]*)))?/y;
    attr.lastIndex = tag.index + tag[0].length;
    for (let m = attr.exec(markup); m; m = attr.exec(markup)) attrs.push([m[1], m[2] ?? m[3] ?? m[4] ?? ""]);
    return attrs;
  });
}

/**
 * What is wrong with the frames in a source, and how many it makes. A frame's `allow` must be readable here: a plain
 * string, never a computed value or a spread that could carry one. Anywhere in a file that makes a frame, `allow` set
 * by `setAttribute`, by property or by Object.assign is held to the same.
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
  // `o.name` or `o["name"]`: the name, or null.
  const member = (e) => (ts.isPropertyAccessExpression(e) ? e.name.text : ts.isElementAccessExpression(e) ? plain(e.argumentExpression) : null);
  // The `allow` of an object literal: `{ allow: x }`, `{ "allow": x }`, `{ allow }`.
  const holdObject = (o) => {
    if (!o || !ts.isObjectLiteralExpression(o)) return;
    for (const p of o.properties) {
      if (ts.isShorthandPropertyAssignment(p) && p.name.text === "allow") sets.push([p, p.name]);
      else if (ts.isPropertyAssignment(p) && (ts.isComputedPropertyName(p.name) ? plain(p.name.expression) : p.name.text) === "allow") sets.push([p, p.initializer]);
    }
  };
  const isFrameTag = (el) =>
    el.tagName.getText() === "iframe" || el.attributes.properties.some((a) => ts.isJsxAttribute(a) && a.name.getText() === "component" && plain(a.initializer)?.toLowerCase() === "iframe");
  // `=`, and `+=`, `||=`, `??=`... too.
  const isAssignment = (kind) => kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
  const isJoin = (n) => ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken;
  // A string, a template or a `+` of them, as the text it makes; `joined` keeps the parts already read in a whole.
  const joined = new Set();
  const written = (n) => {
    joined.add(n);
    if (ts.isStringLiteralLike(n)) return n.text;
    if (ts.isParenthesizedExpression(n)) return written(n.expression);
    if (isJoin(n)) return written(n.left) + written(n.right);
    if (ts.isTemplateExpression(n)) return n.head.text + n.templateSpans.map((s) => written(s.expression) + s.literal.text).join("");
    joined.delete(n);
    return COMPUTED;
  };
  const visit = (node) => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && isFrameTag(node)) {
      made++;
      for (const a of node.attributes.properties) {
        if (ts.isJsxSpreadAttribute(a)) at(a, "a frame's attributes are spread: its allow cannot be read");
        else if (/^(?:attr:|prop:)?allow$/i.test(a.name.getText())) hold(a, a.initializer);
      }
    }
    if (ts.isCallExpression(node)) {
      const called = member(node.expression) ?? "";
      const args = node.arguments;
      if (/^createElement(NS)?$/.test(called) && args.some((a) => plain(a)?.toLowerCase() === "iframe")) {
        made++;
        args.forEach(holdObject);
      }
      if (called === "assign") args.forEach(holdObject);
      const named = called === "setAttribute" ? 0 : called === "setAttributeNS" ? 1 : -1;
      if (named >= 0 && plain(args[named])?.toLowerCase() === "allow") sets.push([node, args[named + 1]]);
    }
    if (ts.isBinaryExpression(node) && isAssignment(node.operatorToken.kind) && member(node.left) === "allow") sets.push([node, node.right]);
    // Markup in a string, a template or a join of them: `<iframe allow="…">` for an innerHTML or a srcdoc.
    if (!joined.has(node) && (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node) || isJoin(node))) {
      for (const attrs of markupFrames(written(node))) {
        made++;
        for (const [key, value] of attrs) {
          if (key.includes(COMPUTED)) at(node, "a frame's attributes in markup are computed: its allow cannot be read");
          else if (key.toLowerCase() !== "allow") continue;
          else if (value.includes(COMPUTED)) at(node, "a frame's allow in markup is computed");
          else if (HELD.test(value)) at(node, `a frame in markup is given ${value}`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  if (made > 0) for (const [node, value] of sets) hold(node, value);
  return { made, bad };
}

test("no frame under src/ is given the microphone or the camera", () => {
  const sources = readdirSync(SRC, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && /\.[cm]?[jt]sx?$/.test(e.name));
  const makers = [];
  const bad = [];
  for (const e of sources) {
    const path = join(e.parentPath, e.name);
    const text = readFileSync(path, "utf8");
    if (!/iframe/i.test(text)) continue;
    const name = relative(APP, path);
    const found = frames(name, text);
    if (found.made > 0) makers.push(name);
    bad.push(...found.bad);
  }
  for (const known of MAKERS) assert.ok(makers.includes(known), `${known} makes a frame: found ${makers.join(", ")}`);
  assert.deepEqual(bad, []);
});

test("the scan catches a frame given either, however it is written", () => {
  const made = `const f = document.createElement("iframe"); `;
  const refused = [
    `<iframe allow="microphone" />`,
    `<iframe allow="autoplay; Camera 'src'"></iframe>`,
    `<iframe allow={"clipboard-read; microphone *"} />`,
    "<iframe allow={`camera`} />",
    `<iframe attr:allow="microphone" />`,
    `<iframe allow={policy()} />`,
    `<iframe allow={on ? "camera" : ""} />`,
    `<iframe {...rest} />`,
    `<Dynamic component="iframe" allow="microphone" />`,
    `<Dynamic component={"iframe"} allow={policy} />`,
    `${made}f.setAttribute("allow", "microphone");`,
    `${made}f.setAttributeNS(null, "allow", "microphone");`,
    `${made}f["setAttribute"]("allow", policy);`,
    `${made}f.allow = "camera";`,
    `${made}f.allow = policy;`,
    `${made}f.allow += "; camera";`,
    `${made}f["allow"] = "camera";`,
    `${made}f["allow"] = policy;`,
    `${made}(f as HTMLIFrameElement).allow = policy;`,
    `${made}Object.assign(f, { src, allow: "camera" });`,
    `${made}Object.assign(f, { allow });`,
    `React.createElement("iframe", { "allow": "microphone" });`,
    `el.innerHTML = '<iframe src="x" allow="microphone"></iframe>';`,
    "el.innerHTML = `<iframe src='${src}' allow='autoplay; camera'></iframe>`;",
    'el.innerHTML = `<iframe allow="${policy}"></iframe>`;',
    "el.innerHTML = `<iframe allow=${policy}></iframe>`;",
    'el.innerHTML = `<iframe src="x" ${attrs}></iframe>`;',
    `el.innerHTML = '<iframe allow="' + policy + '"></iframe>';`,
    `el.innerHTML = '<iframe src="' + src + '" allow="camera"></iframe>';`,
    `el.innerHTML = '<iframe title="a > b" allow="camera"></iframe>';`,
    `el.innerHTML = "<IFRAME ALLOW=\\"camera\\">";`,
    'el.innerHTML = `<div>${on ? `<iframe allow="camera">` : ""}</div>`;',
    `el.innerHTML = '<iframe src="x"></iframe>'; el.firstChild.allow = policy;`,
  ];
  for (const text of refused) assert.equal(frames("x.tsx", text).bad.length, 1, `${text}\n${frames("x.tsx", text).bad.join("\n")}`);
  assert.equal(frames("x.mts", `${made}f["allow"] = <string>policy;`).bad.length, 1, "a .mts file, read as TypeScript");
  const fine = [
    `<iframe src="x" />`,
    `<iframe allow="autoplay; clipboard-read; clipboard-write" />`,
    `<Dynamic component="iframe" allow="autoplay" />`,
    `<Dynamic component="video" allow="microphone" />`,
    `${made}f.setAttribute("allow", "");`,
    `${made}f["allow"] = "autoplay";`,
    `${made}Object.assign(f, { src: "x", allow: "autoplay" });`,
    `${made}const allow = f.allow === "camera";`,
    'el.innerHTML = `<iframe src="${src}" title="${a > b}" allow="autoplay"></iframe>`;',
    `el.innerHTML = '<iframe src="x"></iframe><p allow="camera">';`,
    `const no = "No <iframe>, <object> or microphone in a Page.";`,
    `<video allow="microphone" />`,
    `o.allow = x;`,
    `Object.assign(o, { allow });`,
  ];
  for (const text of fine) assert.deepEqual(frames("x.tsx", text).bad, [], text);
});
