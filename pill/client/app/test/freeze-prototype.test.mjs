// The code theme (src/design/pill-theme.mjs) under a frozen `Object.prototype`, as the desktop app's web view has it
// (`"freezePrototype": true` in pill/desktop/tauri.conf.json): made as the module loads, and taken by Pierre's libraries.
// Each case is a Node of its own that freezes the prototype first and imports after, as the web view does.
// And what the build does to xterm.js, which assigns `toString` on a plain object as it loads (vite.config.ts). Mermaid
// needs nothing done to it: its bundle, as published, loads and draws there.
// (The built chunks, in a browser: freeze-prototype-chunks.test.mjs.)

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { SourceMap } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { load } from "./ts.mjs";
import { ownNames, ownNamesIn } from "../vite.config.ts";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const THEME = JSON.stringify(resolve(APP, "src/design/pill-theme.mjs"));
const { PALETTES } = await load("appearance/palettes");
const hued = PALETTES.find((p) => p.style === "hued");

/** What `body` prints, run as a module with `theme` (pill-theme.mjs) imported after `Object.prototype` is frozen, or not. */
function run(body, { frozen = true } = {}) {
  const code = `${frozen ? "Object.freeze(Object.prototype);" : ""}
const say = (v) => process.stdout.write(JSON.stringify(v));
const hued = JSON.parse(${JSON.stringify(JSON.stringify(hued))});
const theme = await import(${THEME});
${body}`;
  return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", code], { cwd: APP, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
}

test("the desktop app still freezes the prototype", () => {
  const conf = JSON.parse(readFileSync(resolve(APP, "../../desktop/tauri.conf.json"), "utf8"));
  assert.equal(conf.app.security.freezePrototype, true);
});

test("the freeze is the one that breaks a plain assignment", () => {
  assert.equal(run(`let said = null; try { const o = {}; o["constructor"] = 1; } catch (e) { said = e.name; } say(said);`), "TypeError");
});

const THEMES = `say({
  ink: theme.pillInk, paper: theme.pillPaper, themes: theme.pillThemes, brand: theme.BRAND,
  dark: theme.buildPierreTheme(hued, "dark"), light: theme.buildPierreTheme(hued, "light"),
  pill: theme.buildPierreTheme({ id: "pill" }, "dark") === theme.pillInk && theme.buildPierreTheme({ id: "pill" }, "light") === theme.pillPaper,
  trees: theme.treeVars(hued),
});`;

test("every theme is made under it, the same as without it, `constructor` coloured like the names", () => {
  assert.ok(hued, "a hued palette");
  const got = run(THEMES);
  assert.deepEqual(got, run(THEMES, { frozen: false }));
  assert.equal(got.pill, true);
  for (const [t, name] of [[got.ink, "#86C7C0"], [got.paper, "#185D58"], [got.dark, hued.dark.name], [got.light, hued.light.name]]) {
    assert.deepEqual(t.zed.style.syntax.constructor, { color: name });
    assert.deepEqual(t.zed.style.syntax.namespace, { color: name });
  }
});

test("a syntax map is a plain object still, `constructor` its own", () => {
  assert.deepEqual(run(`const s = theme.pillInk.zed.style.syntax; say([Object.getPrototypeOf(s) === Object.prototype, Object.hasOwn(s, "constructor"), s.hasOwnProperty("comment")]);`), [true, true, true]);
});

test("Pierre's highlighter draws code with it", () => {
  const html = run(`const { codeToHtml } = await import("@pierre/highlights");
const html = await codeToHtml("class A { constructor() { return 1; } }", { lang: "javascript", themes: { light: theme.pillPaper.zed, dark: theme.pillInk.zed }, defaultColor: "light-dark()" });
say(typeof html === "string" ? html : new TextDecoder().decode(html));`);
  assert.match(html, /constructor/);
  assert.match(html, /light-dark\(/);
});

test("the build gives xterm.js's `toString` an own property, and leaves every other use of the name alone", () => {
  const src = "var n;(r=>{function i(a){return a+1}r.toString=i;function e(a){return a}r.fromString=e})(n||={});";
  const made = ownNames(src);
  assert.notEqual(made, src);
  const said = execFileSync(process.execPath, ["--input-type=module", "-e", `Object.freeze(Object.prototype);${made}process.stdout.write(JSON.stringify([n.toString(1), n.fromString(1), Object.keys(n)]))`], { encoding: "utf8" });
  assert.deepEqual(JSON.parse(said), [2, 1, ["toString", "fromString"]]);
  for (const same of ["a.toString()===b;", "if(a.toString==i){}", "x=a.toString;", "a.b.toString=i;", "y=a.toString=i;"]) assert.equal(ownNames(same), same);
});

test("each xterm.js file that needs it is one the build changes", () => {
  const changed = ["xterm/lib/xterm.mjs", "addon-webgl/lib/addon-webgl.mjs"].map((f) => readFileSync(resolve(APP, "node_modules/@xterm", f), "utf8")).map((code) => ownNames(code) !== code);
  assert.deepEqual(changed, [true, true]);
});

test("its source map places what it moved where it was: the object, the value and all that follows on the line", () => {
  const src = "var n;(r=>{function i(a){return a+1}r.toString=i;function e(a){return a}r.valueOf=e})(n||={});last();";
  const made = ownNamesIn(src);
  const code = made.toString();
  const map = new SourceMap(JSON.parse(made.generateMap({ hires: true, source: "x.mjs", includeContent: true }).toString()));
  const from = (at) => map.findEntry(0, at).originalColumn;
  const objects = [...code.matchAll(/Object\.defineProperty\((r),"(\w+)",\{value:(\w)/g)];
  assert.deepEqual(objects.map((m) => m[2]), ["toString", "valueOf"]);
  for (const m of objects) {
    const was = src.indexOf(`r.${m[2]}=${m[3]}`);
    assert.equal(from(m.index + "Object.defineProperty(".length), was, `${m[2]}: the object`);
    assert.equal(from(m.index + m[0].length - 1), was + `r.${m[2]}=`.length, `${m[2]}: the value`);
  }
  for (const after of ["function e", "last()"]) assert.equal(from(code.indexOf(after)), src.indexOf(after), after);
  assert.equal(ownNamesIn("a.toString();"), null);
});

const MERMAID = readFileSync(resolve(APP, "node_modules/mermaid/dist/mermaid.min.js"), "utf8");

test("Mermaid as published loads and draws where the prototype is frozen, the same as where it is not", async () => {
  /** What Mermaid draws in a realm of its own, with no page at all, `Object.prototype` frozen or not. */
  const drawn = async (frozen) => {
    const context = vm.createContext({ setTimeout, clearTimeout, TextEncoder, TextDecoder, URL, performance, queueMicrotask, structuredClone });
    if (frozen) vm.runInContext("Object.freeze(Object.prototype)", context);
    vm.runInContext(MERMAID, context);
    context.mermaid.initialize({ startOnLoad: false, securityLevel: "stricter", theme: "base" });
    // Names the prototype holds, as a diagram's own.
    return (await context.mermaid.render("d", "flowchart TD\n  constructor --> toString\n  valueOf --> constructor")).svg;
  };
  const svg = await drawn(true);
  for (const name of ["constructor", "toString", "valueOf"]) assert.ok(svg.includes(`>${name}</text>`), name);
  assert.equal(svg, await drawn(false));
});
