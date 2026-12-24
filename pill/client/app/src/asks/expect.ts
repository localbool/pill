// The ask's revision as it is drawn now, sent with an answer (`expect_rev`): the hub refuses the answer when its part
// was rewritten since (`ask.update`), so an answer never lands on words the member did not read. A part shown as
// rewritten and not yet looked at (`held.ts`: `changed`, until edited or dismissed) is sent with the revision it was
// read at before, so a tap made before reading it is refused too. So is one on a part rewritten while it was drawn
// nowhere (`unseenSince`): a tick on a row of Needs you never goes with a revision the member has not seen.

import type { Row } from "@pill/sync";
import { the } from "../sync";
import { heldNow, unseenSince } from "./held";

export function expectRev(ask: string, part?: string): { expect_rev?: number } {
  const h = part ? heldNow(ask, part) : {};
  if (h.changed && h.before !== undefined) return { expect_rev: h.before };
  let row: Row | null | undefined;
  try {
    row = the().row("ask", ask);
  } catch {
    return {};
  }
  if (part) {
    const p = ((row?.parts as Row[] | undefined) ?? []).find((x) => String(x.id) === part);
    const was = unseenSince(ask, part, Number(p?.updated_rev ?? 0));
    if (was !== undefined) return { expect_rev: was };
  }
  const rev = Number(row?.rev);
  return rev > 0 ? { expect_rev: rev } : {};
}
