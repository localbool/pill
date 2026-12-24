// How a question reads to a part answered by its own controls (`planOwn.ts`), on the ask's page (`AskView.tsx`) and on
// its card (`AskCard.tsx`) alike: whether that part's button may send it along, and whether the member put anything in
// it to lose.

import type { Row } from "@pill/sync";
import { drawsCardApproval } from "../chat/cardsData";
import { heldNow } from "./held";
import { isOwnPart } from "./ownParts";
import { yesOnItsOwn } from "./quick";
import type { Value } from "./when";

/** One question as it stands (`stagedValue`), with its files still on their way up. */
export type OwnQ = { part: Row; value: Value | null; skipped: boolean; words: boolean; sendsNotes: boolean; uploading: number; noteUploading: number };

export const goingUp = (q: OwnQ): boolean => !q.skipped && ((!q.words && q.uploading > 0) || q.noteUploading > 0);

/** A yes only its own button gives (`yesOnItsOwn`): never sent along by another part's. */
export const byItself = (ask: Row, q: OwnQ): boolean => (q.value?.kind === "yes" || q.value?.kind === "always") && yesOnItsOwn(ask, q.part);

/** Whether another part's button may send it. Never a share's approval, answered on its own terms (`CardApprovalPart`). */
export const sendable = (ask: Row, q: OwnQ): boolean => !isOwnPart(q.part) && !drawsCardApproval(q.part) && !byItself(ask, q) && !goingUp(q) && !!q.value && !q.skipped;

/** Whether the member put something of their own in it: a pick, words, a comment, files, an edit or notes. */
export function touched(ask: string, q: OwnQ): boolean {
  const h = heldNow(ask, String(q.part.id));
  if (q.skipped) return false;
  return !!h.picked?.length || !!h.words?.trim() || !!h.note?.trim() || !!h.files?.length || !!h.noteFiles?.length || !!h.noteRefs?.length || h.model !== undefined || !!h.edit || q.sendsNotes || goingUp(q);
}
