// The build writes `<name>.br` beside each hashed text file under dist/assets (vite.config.ts, `brotliAssets`), for
// the hub to send a browser that asks for brotli (pill/crates/hub/src/front.rs). Each one is the file's own bytes,
// brotli'd; a source map, a picture or a `.woff2` font gets none (a raw `.ttf` font does).

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { randomBytes as noise } from "node:crypto";
import { BROTLI_FILE, brotliOf } from "../vite.config.ts";

const DIST = join(import.meta.dirname, "../dist");

test("brotliOf: the bytes back whole, and nothing for bytes it cannot shrink", async () => {
  const text = Buffer.from("export const pill = 'pill';\n".repeat(400));
  const packed = await brotliOf(text);
  assert.ok(packed && packed.length < text.length / 4, `well shrunk: ${packed?.length} of ${text.length}`);
  assert.deepEqual(brotliDecompressSync(packed), text);
  assert.equal(await brotliOf(noise(4096)), null, "random bytes: no .br");
});

test("which files get a .br: scripts, styles, SVG, JSON, WebAssembly and raw fonts; never a map, a picture, a woff2 or a .br", () => {
  for (const name of ["index-AbCd.js", "w-AbCd.mjs", "index-AbCd.css", "i-AbCd.svg", "f-AbCd.json", "m-AbCd.wasm", "ArimoCF-Regular-AbCd.ttf"]) assert.ok(BROTLI_FILE.test(name), name);
  for (const name of ["index-AbCd.js.map", "p-AbCd.png", "f-AbCd.woff2", "index-AbCd.js.br", "ArimoCF-Regular-AbCd.ttf.br", "f-AbCd.ttf.map", "m-AbCd.glb", "index.html"]) assert.ok(!BROTLI_FILE.test(name), name);
});

test("the build: every hashed script and style has its .br beside it, the same bytes brotli'd", { skip: !existsSync(join(DIST, "assets")) && "no build" }, () => {
  const names = readdirSync(join(DIST, "assets"));
  const text = names.filter((n) => BROTLI_FILE.test(n));
  assert.ok(text.some((n) => n.endsWith(".js")) && text.some((n) => n.endsWith(".css")), "a built app");
  let packed = 0;
  for (const name of text) {
    const at = join(DIST, "assets", name);
    if (!existsSync(`${at}.br`)) continue;
    packed++;
    assert.deepEqual(brotliDecompressSync(readFileSync(`${at}.br`)), readFileSync(at), name);
  }
  // Every script and style of any size is text brotli shrinks.
  for (const name of text.filter((n) => /\.(js|css)$/.test(n) && readFileSync(join(DIST, "assets", n)).length > 1024)) assert.ok(names.includes(`${name}.br`), `${name}.br`);
  // Every raw TrueType font in the build: each brotli'd, and well under its own size.
  const fonts = names.filter((n) => n.endsWith(".ttf"));
  assert.ok(fonts.length >= 2, `raw .ttf fonts: ${fonts}`);
  for (const name of fonts) {
    assert.ok(names.includes(`${name}.br`), `${name}.br`);
    const raw = readFileSync(join(DIST, "assets", name)).length;
    const br = readFileSync(join(DIST, "assets", `${name}.br`)).length;
    assert.ok(br < raw * 0.75, `${name}.br: ${br} of ${raw}`);
  }
  assert.ok(packed > 0);
  assert.deepEqual(names.filter((n) => n.endsWith(".br") && !BROTLI_FILE.test(n.slice(0, -3))), [], "a .br only beside what is brotli'd");
});
