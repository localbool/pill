// A digest of rows, the same wherever it is taken: in the worker over its
// copy, and in a test over the record's rows. Two copies with the same
// digest hold the same rows under the same kinds and keys. For measuring
// and testing; a screen never needs it.

import type { Json, Row } from "./frames.js";

/** A value as JSON with every object's fields in order. */
export function canonical(value: Json | undefined): string {
  if (value === null || value === undefined || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
}

/** FNV-1a over a string's UTF-16 units, from `seed`. */
function fnv(text: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * The digest of rows given as kind, key and row, in any order. Each row is one line: its kind and its key as JSON
 * strings, then its canonical row, so no kind or key (a `\u0001` or a newline in it too) can run into the next part:
 * `["a\u0001b", "c"]` and `["a", "b\u0001c"]` are two lines, never one. Only this package reads a digest (the worker's
 * copy against a test's or a bench's rows, both taken here), so its text is this function's alone.
 */
export function digest(rows: Iterable<[string, string, Row]>): { rows: number; digest: string } {
  const lines: string[] = [];
  for (const [kind, key, row] of rows) lines.push(JSON.stringify(kind) + "\u0001" + JSON.stringify(key) + "\u0001" + canonical(row));
  lines.sort();
  let a = 0x811c9dc5;
  let b = 0x01234567;
  for (const line of lines) {
    a = fnv(line + "\n", a);
    b = fnv("\n" + line, b);
  }
  return { rows: lines.length, digest: a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0") };
}
