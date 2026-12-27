#!/usr/bin/env node
// What the browser fetches before the app can draw its first screen, read from a built dist/: index.html's module
// script and stylesheets, and every chunk those scripts import statically (a dynamic `import()` is not one). The size
// of each as built (raw, and its `.br` beside it), and with --modules what each script is made of, from its source map.
//
//   node tools/boot-graph.mjs [dist] [--modules] [--json]
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runDirectly } from "./run-directly.mjs";

const SELF = fileURLToPath(import.meta.url);

/** The chunks a built script imports statically, as written. A build keeps them at the head of the file, or as re-exports. */
export function staticImports(code) {
  const out = new Set();
  for (const m of code.matchAll(/(?:^|[;}\s])(?:import|export)\s*(?:[\w$*]+(?:\s+as\s+[\w$]+)?\s*,?\s*)?(?:\{[^{}]*\}\s*)?(?:from\s*)?["'](\.\.?\/[^"']+\.js)["']/g)) out.add(m[1]);
  return [...out];
}

/** The first load of a built `dist`: its scripts and stylesheets, each `{ file, raw, br }`. */
export function bootGraph(dist) {
  const html = readFileSync(join(dist, "index.html"), "utf8");
  const tags = [...html.matchAll(/<(script|link)\b[^>]*>/g)].map((m) => m[0]);
  const at = (tag, name) => tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
  const local = (url) => url.replace(/^\.?\//, "");
  const size = (file) => {
    const path = join(dist, file);
    return { file, raw: statSync(path).size, br: existsSync(`${path}.br`) ? statSync(`${path}.br`).size : statSync(path).size };
  };
  const entries = tags.filter((t) => t.startsWith("<script") && at(t, "type") === "module").map((t) => local(at(t, "src")));
  const preloaded = tags.filter((t) => at(t, "rel") === "modulepreload").map((t) => local(at(t, "href")));
  const css = tags.filter((t) => at(t, "rel") === "stylesheet").map((t) => local(at(t, "href")));
  if (!entries.length) throw new Error(`${dist}/index.html names no module script`);
  const seen = new Set();
  const walk = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const spec of staticImports(readFileSync(join(dist, file), "utf8"))) walk(posix.join(posix.dirname(file), spec));
  };
  entries.forEach(walk);
  preloaded.forEach(walk);
  const total = (list, key) => list.reduce((n, f) => n + f[key], 0);
  const js = [...seen].map(size).sort((a, b) => b.raw - a.raw);
  const sheets = css.map(size);
  return { js, css: sheets, files: js.length + sheets.length, jsRaw: total(js, "raw"), cssRaw: total(sheets, "raw"), jsBr: total(js, "br"), cssBr: total(sheets, "br") };
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/** How many bytes of a built script came from each source, worked out from its map's segments. */
export function modulesOf(dist, file) {
  // A chunk the build writes itself (Vite's preload helper) has no map.
  if (!existsSync(join(dist, `${file}.map`))) return [];
  const code = readFileSync(join(dist, file), "utf8").split("\n");
  const map = JSON.parse(readFileSync(join(dist, `${file}.map`), "utf8"));
  const by = new Map();
  let source = 0;
  map.mappings.split(";").forEach((line, row) => {
    let column = 0, last = 0, held = null;
    const take = (to) => held !== null && by.set(held, (by.get(held) ?? 0) + to - last);
    for (const segment of line ? line.split(",") : []) {
      const fields = [];
      let value = 0, shift = 0;
      for (const c of segment) {
        const d = B64.indexOf(c);
        value += (d & 31) * 2 ** shift;
        if (d & 32) shift += 5;
        else {
          fields.push(value % 2 ? -Math.floor(value / 2) : value / 2);
          value = shift = 0;
        }
      }
      column += fields[0];
      take(column);
      last = column;
      if (fields.length > 1) held = map.sources[(source += fields[1])];
      else held = null;
    }
    take(code[row]?.length ?? last);
  });
  return [...by].map(([name, bytes]) => ({ name: name.replace(/^(\.\.\/)+/, ""), bytes })).sort((a, b) => b.bytes - a.bytes);
}

function main(argv) {
  const dist = resolve(argv.find((a) => !a.startsWith("--")) ?? join(dirname(SELF), "../dist"));
  const got = bootGraph(dist);
  if (argv.includes("--json")) return console.log(JSON.stringify(argv.includes("--modules") ? { ...got, js: got.js.map((f) => ({ ...f, modules: modulesOf(dist, f.file) })) } : got));
  const kb = (n) => (n / 1000).toFixed(1).padStart(8);
  for (const f of [...got.js, ...got.css]) {
    console.log(`${kb(f.raw)} KB ${kb(f.br)} KB br  ${f.file}`);
    if (argv.includes("--modules") && f.file.endsWith(".js")) for (const m of modulesOf(dist, f.file)) if (m.bytes > 2000) console.log(`          ${kb(m.bytes)} KB  ${m.name}`);
  }
  console.log(`boot: ${got.files} files (${got.js.length} js, ${got.css.length} css), ${kb(got.jsRaw + got.cssRaw).trim()} KB raw (js ${kb(got.jsRaw).trim()}, css ${kb(got.cssRaw).trim()}), ${kb(got.jsBr + got.cssBr).trim()} KB brotli`);
}

if (runDirectly(import.meta.url)) main(process.argv.slice(2));
