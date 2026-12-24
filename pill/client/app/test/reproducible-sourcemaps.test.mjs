// Source maps emitted by Vite 8 / Rolldown carry random per-build `ROLLDOWN_FILE_URL_<token>` placeholders in
// `sourcesContent` (`vite.config.ts`, `normalizeSourceMaps`). Normalizing them to deterministic indices keeps two
// independent builds byte-for-byte identical.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { normalizeSourceMap } from "../vite.config.ts";

const DIST = join(import.meta.dirname, "../dist");

test("normalizeSourceMap: two builds with different random tokens normalize to identical bytes", () => {
  const buildA = JSON.stringify({
    version: 3,
    sources: ["a.wasm", "b.ttf", "c.ts"],
    sourcesContent: [
      "export default import.meta.ROLLDOWN_FILE_URL_32347692629368186;",
      "export default import.meta.ROLLDOWN_FILE_URL_81729304112233445;",
      "const x = import.meta.ROLLDOWN_FILE_URL_32347692629368186;",
    ],
    mappings: "AAAA",
  });
  const buildB = JSON.stringify({
    version: 3,
    sources: ["a.wasm", "b.ttf", "c.ts"],
    sourcesContent: [
      "export default import.meta.ROLLDOWN_FILE_URL_99118822773366445;",
      "export default import.meta.ROLLDOWN_FILE_URL_10293847561029384;",
      "const x = import.meta.ROLLDOWN_FILE_URL_99118822773366445;",
    ],
    mappings: "AAAA",
  });
  const normA = normalizeSourceMap(buildA);
  const normB = normalizeSourceMap(buildB);
  assert.equal(normA, normB);
  const parsed = JSON.parse(normA);
  assert.deepEqual(parsed.sourcesContent, [
    "export default import.meta.ROLLDOWN_FILE_URL_0;",
    "export default import.meta.ROLLDOWN_FILE_URL_1;",
    "const x = import.meta.ROLLDOWN_FILE_URL_0;",
  ]);
});

test("normalizeSourceMap: leaves maps without Rolldown file URL placeholders untouched verbatim", () => {
  const raw = '{\n  "version": 3,\n  "sourcesContent": ["export const x = 1;"]\n}\n';
  assert.equal(normalizeSourceMap(raw), raw);
});

test("the build: no emitted source map retains random Rolldown file URL tokens", { skip: !existsSync(join(DIST, "assets")) && "no build" }, () => {
  const maps = readdirSync(join(DIST, "assets")).filter((n) => n.endsWith(".map"));
  assert.ok(maps.length > 0, "built source maps present");
  for (const name of maps) {
    const text = readFileSync(join(DIST, "assets", name), "utf8");
    const bad = text.match(/\bROLLDOWN_FILE_URL_(?![0-9]+\b)[A-Za-z0-9_$]+\b|\bROLLDOWN_FILE_URL_[0-9]{4,}\b/g);
    assert.equal(bad, null, `${name} still contains random Rolldown token: ${bad}`);
  }
});
