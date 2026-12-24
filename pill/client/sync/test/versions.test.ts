// A thread's versions on the device read the transcript as the record does.

import { test } from "node:test";
import assert from "node:assert/strict";

import { currentVersion, shows, switchers } from "../src/versions.js";
import type { Version } from "../src/versions.js";

const versions: Version[] = [
  { n: 1, parent: 0, from: 0, until: 6 },
  { n: 2, parent: 1, edited: 4, from: 7, until: 10 },
  { n: 3, parent: 2, edited: 8, from: 11 },
];
const shown = (n: number) => Array.from({ length: 15 }, (_, s) => s).filter((s) => shows(versions, n, s));

test("each version shows its parent's pieces before the edit, then its own", () => {
  assert.deepEqual(shown(1), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(shown(2), [0, 1, 2, 3, 7, 8, 9, 10]);
  assert.deepEqual(shown(3), [0, 1, 2, 3, 7, 11, 12, 13, 14]);
  assert.equal(currentVersion(versions), 3);
  assert.ok(shows([], 1, 99), "a thread never edited shows everything");
});

test("a waiting version shows only what it keeps of its parent", () => {
  const waiting: Version[] = [{ n: 1, parent: 0, from: 0 }, { n: 2, parent: 1, edited: 4 }];
  assert.deepEqual([0, 1, 2, 3, 4, 5].filter((s) => shows(waiting, 2, s)), [0, 1, 2, 3]);
});

test("switchers sit on the edited message and on each edit's first message", () => {
  // Member messages: 1 and 4 in version 1, 7 (the edit of 4) and 8 in version 2, 11 (the edit of 8) in version 3.
  const members = [1, 4, 7, 8, 11];
  const on1 = switchers(versions, 1, members);
  assert.deepEqual([...on1.entries()], [[4, { options: [1, 2], at: 0 }]]);
  const on2 = switchers(versions, 2, members);
  assert.deepEqual(on2.get(7), { options: [1, 2], at: 1 });
  assert.deepEqual(on2.get(8), { options: [2, 3], at: 0 });
  const on3 = switchers(versions, 3, members);
  assert.deepEqual(on3.get(7), { options: [1, 2], at: 1 });
  assert.deepEqual(on3.get(11), { options: [2, 3], at: 1 });
  assert.equal(switchers([], 1, members).size, 0);
});
