// What waits on a file, read from the hub for a press that came before the file's view told its host (`startFacts`):
// Notice Focus's Start thread (`itm_01MA5Y69P3ECQ5G36ZP61WA1YW`) and an ask's Approve or Request changes
// (`itm_01MA6PWSN5KW9E1S3N1RWZ67M7`), pressed while the file's bytes still mint or with its machine away. Never
// throws: a read that fails, a mapping that throws, or a hub that has not answered in `START_READ_MS` is null, and the
// press goes on with what is known.

import { status } from "../sync";
import { dropGoneReplies } from "./goneReplies";
import { getDeliverable, hubHoldsEdits, listAllNotes, listRevisions } from "./hubBridge";
import { returnedRevision } from "./returnedEdits";
import { OWN_DRAFTS_MOST, startFactsOf, type StartFacts } from "./startFacts";
import type { DeliverableRevisionRecord } from "./types";

/** How long a press waits on the hub for what waits on a file not yet read, before it goes on without it. */
export const START_READ_MS = 5_000;

/** What `DeliverableView` tells on load, read from the hub: with the head as it is now. */
export type ReadStartFacts = StartFacts & { head: DeliverableRevisionRecord | null };

/**
 * Reads what waits on the file; a reply waiting on a note that is gone leaves the queue meanwhile (`goneReplies.ts`),
 * within the same `ms`. `checkReplies` false: the caller asks about the replies itself (an ask's answer, for every file).
 */
export function readStartFacts(id: string, ms = START_READ_MS, checkReplies = true): Promise<ReadStartFacts | null> {
  const read = Promise.all([getDeliverable(id), listRevisions(id, { limit: 50 }), listAllNotes(id, { batch_state: "draft", limit: OWN_DRAFTS_MOST }), checkReplies ? dropGoneReplies(id, undefined, ms) : null])
    .then(([detail, revs, ns]): ReadStartFacts => {
      const m = status()?.member;
      return {
        ...startFactsOf({
          detail,
          revisions: revs.revisions ?? [],
          notes: ns.notes ?? [],
          me: m ? { kind: "member", member: m } : null,
          holdsEdits: hubHoldsEdits(),
          returned: returnedRevision(id),
        }),
        head: detail.head ?? null,
      };
    })
    // `.catch` after the mapping, never `.then(map, fail)`: a throw while mapping is null too, never a rejection that
    // leaves the press waiting (`itm_01MA6PWSN5KW9E1S3N1RWZ67M7` M1).
    .catch(() => null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((done) => (timer = setTimeout(() => done(null), ms)));
  return Promise.race([read, late]).finally(() => clearTimeout(timer));
}
