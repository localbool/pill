// A folded line's chip, from the hint its entry came with: nothing is read from the hub to draw it.

import type { RowHint } from "../rowHint";
import type { RowChip } from "./types";
import { isSayable } from "./parsers/universal";
import { counted, exitSaid, say } from "./words";

/** The chip a hint says, in the app's language; null for one that says nothing here knows how to draw. */
export function chipOf(hint: RowHint | undefined): RowChip | null {
  if (!hint) return null;
  if (hint.added !== undefined && hint.removed !== undefined) return { delta: { added: hint.added, removed: hint.removed } };
  const { count, unit } = hint;
  // The node puts no number, address or id here; one that did is not drawn on a line read over a shoulder.
  const target = hint.target && isSayable(hint.target) ? hint.target : "";
  if (unit === "sandbox") return target ? { target: say("thread.native.sandboxOf", { size: target }) } : null;
  const said = count === undefined || !unit ? "" : unit === "exit" ? (count ? exitSaid(count) : "") : unit === "post" ? `#${count}` : count ? counted(unit, count) : "";
  return target || said ? { ...(target ? { target } : {}), ...(said ? { count: said } : {}) } : null;
}
