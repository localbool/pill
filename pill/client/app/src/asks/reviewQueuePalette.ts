// Quick review in the ⌘K palette (Wave N11 follow-up): the session (`reviewQueue.ts`) started from any screen, over the
// asks that wait in the place shown (a project's, when any wait there), else every place's (Home). Registered by the
// model (`makeModel`), so it is offered wherever the palette opens, the Inbox drawn or not; it reads the model's asks
// as the palette draws, so its count follows them while the palette is open.

import type { Row } from "@pill/sync";
import { registerPaletteCommandProvider, waitingWord } from "../search/commands";
import type { PaletteCommand, PaletteContext } from "../search/commands";
import { isQueueActedOn, isReviewQueueActive, startReviewQueue, waitingQueueIds } from "./reviewQueue";

/** What the command reads of the model. */
export interface QuickReviewReads {
  asks: () => readonly Row[];
  askThreads: () => ReadonlyMap<string, Row>;
  projectOf: (a: Row) => string | null | undefined;
}

export const QUICK_REVIEW_ID = "asks.quick-review";
/** Never "inbox": typing it opens Go to's Inbox, as it always has. */
export const QUICK_REVIEW_KEYWORDS: readonly string[] = ["quick", "review", "asks", "ask", "triage", "waiting", "answer", "focus"];

/**
 * The Inbox a session from the palette runs over, and the asks that wait there: the place shown when one waits there,
 * else Home's (every place). One just acted on in a Quick review may still be listed for a moment, and waits for nobody.
 */
export function quickReviewTarget(read: QuickReviewReads, project: string | null): { project: string | null; ids: string[] } {
  const waiting = (at: string | null) => waitingQueueIds(read.asks(), read.askThreads(), read.projectOf, at).filter((id) => !isQueueActedOn(id));
  if (project !== null) {
    const here = waiting(project);
    if (here.length > 0) return { project, ids: here };
  }
  return { project: null, ids: waiting(null) };
}

/**
 * The command as the palette draws it in `ctx`: with asks waiting, offered on an empty open among the screen's own
 * (`contextual`, so it is never under the cut) and for words, its count as a token; with none, for words alone, saying
 * so. None while a session already runs in the Inbox shown.
 */
export function quickReviewCommands(read: QuickReviewReads, ctx: PaletteContext): PaletteCommand[] {
  if (ctx.screen === "needs" && isReviewQueueActive()) return [];
  const count = quickReviewTarget(read, ctx.project).ids.length;
  const some = count > 0;
  return [
    {
      id: QUICK_REVIEW_ID,
      title: "Quick review",
      keywords: QUICK_REVIEW_KEYWORDS,
      icon: "i-ask",
      meta: waitingWord(count),
      contextual: some,
      offer: some ? "both" : "query",
      // The asks read again as it runs: never a list the palette drew a moment before.
      run: (c, fx) => {
        const at = quickReviewTarget(read, c.project);
        if (!startReviewQueue(at.project, at.ids)) fx.toast("No asks waiting");
      },
    },
  ];
}

/** Offers Quick review in the palette; says how to take it away again. */
export function registerQuickReviewPaletteCommand(read: QuickReviewReads): () => void {
  return registerPaletteCommandProvider(QUICK_REVIEW_ID, (ctx) => quickReviewCommands(read, ctx));
}
