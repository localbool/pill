// A long swipe's reach (shell/swipe.ts `fullAt`): on a wide row, past the actions and 56px more and past 60% of the
// row, as before; on a narrow row whose actions take nearly all of it, still within the row, which slides no further
// than its own width. And when a swipe is a long one (`isFullSwipe`): from rest, past the mark; from a row already
// open, past the mark and 40px on, so a nudge on an open narrow row never settles it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const { fullAt, isFullSwipe } = await load("shell/swipe");

test("a wide row keeps its long swipe where it was", () => {
  // A 320px row with Snooze and Settle (112px): 60% of the row is the further.
  assert.equal(fullAt(112, 320), 192);
  // A 400px row with four actions (224px): past the actions and 56px.
  assert.equal(fullAt(224, 400), 280);
  // Nothing to show yet: 60% of the row.
  assert.equal(fullAt(0, 300), 180);
});

test("a narrow row's long swipe is always within the row", () => {
  // Each reached before the row's end, the room it can slide: [actions, row, where it is reached].
  for (const [w, width, at] of [[192, 180, 164], [168, 180, 164], [124, 180, 164], [96, 180, 152], [224, 232, 216], [192, 212, 196]]) {
    assert.equal(fullAt(w, width), at, `${w} of actions in ${width}`);
    assert.ok(at < width);
  }
  // Four 48px actions on the column at its narrowest (180): reached 16px before the row's end.
  assert.equal(fullAt(192, 180), 164);
});

test("on the column at its narrowest (WebKit QA, 834 coarse, 180px column): a swipe opens, a longer one settles", () => {
  // Copy ID, Pin, Snooze and Settle at 48px each: 192px of actions in a 180px row, which slides 180px at most.
  const [w, width] = [192, 180];
  const at = fullAt(w, width);
  assert.ok(at < width, `reachable: ${at} < ${width}`);
  // A swipe that opens the actions (past half of them) and stops short of the mark does not settle.
  assert.ok(at - w / 2 >= 48, `room between opening (${w / 2}) and settling (${at})`);
  assert.equal(110 > at, false, "a 110px swipe only opens");
  assert.equal(176 > at, true, "a swipe across the row settles");
});

test("from a row already open, a nudge never settles; a deliberate long swipe still does", () => {
  const open = -192; // Copy ID, Pin, Snooze and Settle, 48px each, shown.
  // A 12px nudge left on an open row at the column's coarse widths: it stays open.
  for (const width of [212, 232]) {
    const x = Math.max(-width, open - 12);
    assert.equal(isFullSwipe(x, open, 192, width), false, `an open ${width}px row nudged 12px`);
  }
  // 24px is still a nudge.
  assert.equal(isFullSwipe(-212, open, 192, 212), false);
  // A wide (390px) open row drawn on 40px or more, past its mark (248): it settles.
  assert.equal(fullAt(192, 390), 248);
  assert.equal(isFullSwipe(-260, open, 192, 390), true, "68px on, past the mark");
  assert.equal(isFullSwipe(-232, open, 192, 390), false, "40px on, short of the mark");
  assert.equal(isFullSwipe(-250, -220, 192, 390), false, "past the mark, 30px on");
  // From rest, as before: past the mark is a long swipe.
  assert.equal(isFullSwipe(-165, 0, 192, 180), true);
  assert.equal(isFullSwipe(-160, 0, 192, 180), false);
  assert.equal(isFullSwipe(-249, 0, 192, 390), true);
});
