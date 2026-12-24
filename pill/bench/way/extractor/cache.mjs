// WayBench's fact extractor, part 4: the cache. A model's facts for a reply
// are kept under the SHA-256 of everything that decides them (the extractor
// version, the model and the full prompt), in memory and, given a folder, on
// disk, so re-grading a run, or a reply seen before, costs nothing and gives
// the same facts.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EXTRACTOR_VERSION } from "./prompt.mjs";

/** The cache key of one model's reading of one prompt. */
export function cacheKey({ model, prompt, version = EXTRACTOR_VERSION }) {
  return createHash("sha256").update(JSON.stringify({ v: version, model, prompt })).digest("hex");
}

/**
 * A cache: `get(key)` answers the kept value or undefined; `set(key, value)`
 * keeps it. With `dir`, values are also written to `<dir>/<key>.json`
 * (atomically: a temp file renamed) and read back from there.
 */
export function createCache({ dir = null } = {}) {
  const mem = new Map();
  const stats = { hits: 0, misses: 0, writes: 0 };
  if (dir) mkdirSync(dir, { recursive: true });
  const file = (key) => join(dir, `${key}.json`);
  return {
    stats,
    get(key) {
      if (mem.has(key)) {
        stats.hits++;
        return structuredClone(mem.get(key));
      }
      if (dir && existsSync(file(key))) {
        try {
          const v = JSON.parse(readFileSync(file(key), "utf8"));
          mem.set(key, v);
          stats.hits++;
          return structuredClone(v);
        } catch {
          // A torn or foreign file is a miss, never an error.
        }
      }
      stats.misses++;
      return undefined;
    },
    set(key, value) {
      mem.set(key, structuredClone(value));
      stats.writes++;
      if (dir) {
        const tmp = `${file(key)}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify(value));
        renameSync(tmp, file(key));
      }
    },
    get size() {
      return mem.size;
    },
  };
}
