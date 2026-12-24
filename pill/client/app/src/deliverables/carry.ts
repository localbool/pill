// What a brief about a deliverable carries to the thread Start makes (`Brief.deliverableCarry`): the member's draft
// notes, any unreturned edits and the replies that wait, as ONE batch to the new thread (#36396 P2-3): one event, one
// wake, there. Never each reply on its own, which would wake the file's old thread once per reply. Run by the composer
// once the hub made the thread and took its first message, never before Start and never on a refusal.

import type { DeliverableCarry } from "../route";
import { dropGoneReplies } from "./goneReplies";
import { sendDeliverableCommand } from "./hubBridge";
import { repliesNamedSince, takeBatchReplies } from "./replyQueue";
import { DELIVERABLE_COMMANDS, type DeliverableCommandName } from "./types";

/**
 * Sends what waits on the deliverable to `thread` in one batch: the drafts, the unreturned member edits and the replies
 * (reply-only too). What fails stays where it was, on the file: drafts stay drafts, replies stay queued (an older hub
 * that takes replies one by one keeps those it took gone, `holdCompat.ts::sendRepliesAware`). Says how many went and how
 * many did not; a reply on a note still a draft is neither: it stays queued until its note has gone.
 */
export async function flushDeliverableCarry(carry: DeliverableCarry, thread: string): Promise<{ sent: number; failed: number }> {
  const ids = [...(carry.draftIds ?? [])];
  const hasEdits = Boolean(carry.editsFrom);
  // One on a draft discarded elsewhere since goes first: the hub would refuse the whole batch for it.
  const named = repliesNamedSince(carry.deliverable);
  const drafts = carry.hasQueuedReplies ? await dropGoneReplies(carry.deliverable) : [];
  const replies = carry.hasQueuedReplies ? takeBatchReplies(carry.deliverable) : null;
  // One on a note still a draft waits until the note has gone, as in the file's own Send (`DeliverableSurface`): the hub
  // reads a batch's replies before its drafts, and refuses the whole of it for one on a draft. So does one on a draft the
  // hub named while it was asked.
  for (const note of [...ids, ...drafts, ...named()]) replies?.keep?.(note);
  const count = ids.length + (hasEdits ? 1 : 0) + (replies?.replies.length ?? 0);
  // Let go in a `finally` (#36396 m-B): only the hub taking the batch sends the replies; anything else leaves them queued.
  let sent = false;
  try {
    if (!count) return { sent: 0, failed: 0 };
    await sendDeliverableCommand(DELIVERABLE_COMMANDS.noteSendBatch as DeliverableCommandName, {
      deliverable: carry.deliverable,
      notes: ids,
      thread,
      ...(carry.editsFrom ? { edits_from: carry.editsFrom } : {}),
      ...(replies?.replies.length ? { replies: replies.replies } : {}),
    });
    sent = true;
    return { sent: count, failed: 0 };
  } catch (err) {
    console.error("new thread: what waited on the deliverable", err);
    return { sent: 0, failed: count };
  } finally {
    replies?.done(sent);
  }
}
