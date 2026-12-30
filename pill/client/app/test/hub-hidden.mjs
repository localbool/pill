// The hub's one set of characters no name keeps (`hidden`, crates/proto/src/invisible.rs), read from its source, for the
// tests that hold the app's copies to it. A form this cannot read fails the test that asked.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SOURCE = fileURLToPath(new URL("../../../crates/proto/src/invisible.rs", import.meta.url));

/** Whether a code point is in the set with the joiners allowed: U+200C and U+200D, which `Joiners` decides, are not. */
export function hubHidden() {
  const src = readFileSync(SOURCE, "utf8");
  const m = src.match(/pub\(crate\) fn hidden\(c: char, joiners: Joiners\) -> bool \{\s*match c \{\s*'\\u\{200C\}' \| '\\u\{200D\}' => joiners == Joiners::Refused,\s*_ => matches!\(\s*c,([^)]*)\),?\s*\}\s*\}/);
  assert.ok(m, "`hidden` is found in invisible.rs");
  const ranges = m[1]
    .split("|")
    .filter((part) => part.trim())
    .map((part) => {
      const one = part.trim().match(/^'\\u\{([0-9A-F]+)\}'(?:\.\.='\\u\{([0-9A-F]+)\}')?$/);
      assert.ok(one, `read as a code point or a range: ${part.trim()}`);
      return [parseInt(one[1], 16), parseInt(one[2] ?? one[1], 16)];
    });
  assert.ok(ranges.length >= 15, `every range read (${ranges.length})`);
  return (cp) => ranges.some(([lo, hi]) => cp >= lo && cp <= hi);
}
