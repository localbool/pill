// Quick review in the ⌘K palette (Wave N11 follow-up): the session (`reviewQueue.ts`) started from any screen, over the
// asks that wait in the place shown (a project's, when any wait there), else every place's (Home). Registered by the
// model (`makeModel`), so it is offered wherever the palette opens, the Inbox drawn or not; it reads the model's asks
// as the palette draws, so its count follows them while the palette is open.

import type { Row } from "@pill/sync";
import { registerPaletteCommandProvider, waitingWord } from "../search/commands";
import type { PaletteCommand, PaletteContext } from "../search/commands";
import { isReviewQueueActive, reviewQueueCount, startReviewQueue, waitingQueueIds } from "./reviewQueue";

/** What the command reads of the model. */
export interface QuickReviewReads {
  asks: () => readonly Row[];
  askThreads: () => ReadonlyMap<string, Row>;
  projectOf: (a: Row) => string | null | undefined;
}

export const QUICK_REVIEW_ID = "asks.quick-review";
/** Never "inbox": typing it opens Go to's Inbox, as it always has. */
export const QUICK_REVIEW_KEYWORDS: readonly string[] = ["quick", "review", "asks", "ask", "triage", "waiting", "answer", "focus"];

/** The Inbox a session from the palette runs over: the place shown when an ask waits there, else Home's (every place). */
export function quickReviewTarget(read: QuickReviewReads, project: string | null): { project: string | null; count: number } {
  if (project !== null) {
    const here = reviewQueueCount(read.asks(), read.askThreads(), read.projectOf, project);
    if (here > 0) return { project, count: here };
  }
  return { project: null, count: reviewQueueCount(read.asks(), read.askThreads(), read.projectOf, null) };
}

/**
 * The command as the palette draws it in `ctx`: with asks waiting, offered on an empty open among the screen's own
 * (`contextual`, so it is never under the cut) and for words, its count as a token; with none, for words alone, saying
 * so. None while a session already runs in the Inbox shown.
 */
export function quickReviewCommands(read: QuickReviewReads, ctx: PaletteContext): PaletteCommand[] {
  if (ctx.screen === "needs" && isReviewQueueActive()) return [];
  const { count } = quickReviewTarget(read, ctx.project);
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
        const ids = waitingQueueIds(read.asks(), read.askThreads(), read.projectOf, at.project);
        if (!startReviewQueue(at.project, ids)) fx.toast("No asks waiting");
      },
    },
  ];
}

/** Offers Quick review in the palette; says how to take it away again. */
export function registerQuickReviewPaletteCommand(read: QuickReviewReads): () => void {
  return registerPaletteCommandProvider(QUICK_REVIEW_ID, (ctx) => quickReviewCommands(read, ctx));
}
