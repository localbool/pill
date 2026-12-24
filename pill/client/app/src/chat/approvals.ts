// The shares waiting on the member in the In-app chat (`ChatApproval.tsx`): which open asks are the chat's own, and
// where each stands among its messages. Pure.

import type { Row } from "@pill/sync";
import type { Line } from "./inApp";

const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

/** An ask's open share approval, if that is what it asks (`draws`: `cardsData.ts`'s `drawsCardApproval`). */
export const shareAskPart = (ask: Row, draws: (part: Row) => boolean): Row | null => ((ask.parts as Row[] | undefined) ?? []).find((p) => !p.answer && draws(p)) ?? null;

/** When an ask was raised. */
export const raisedAt = (ask: Row): number => Number((ask.raised as Row | undefined)?.at) || 0;

/** The open shares of the chat's thread, oldest first. */
export function chatApprovals(asks: readonly Row[], thread: string | null, draws: (part: Row) => boolean): Row[] {
  if (!thread) return [];
  return asks.filter((a) => str(a.thread) === thread && !!shareAskPart(a, draws)).sort((a, b) => raisedAt(a) - raisedAt(b));
}

/** One share in the chat: waiting (`word` empty), or answered here a moment ago, as it reads. */
export interface ChatShare {
  id: string;
  at: number;
  word: string;
}
export type ChatLine = Line | { kind: "share"; key: string; share: ChatShare };

/** When a run's first message came. */
const lineAt = (l: Line): number | null => (l.kind === "run" ? (l.bubbles[0]?.message.at ?? null) : null);

/**
 * The conversation with its shares put in where they were asked: each after the last run begun by then (never within
 * one, nor between a stamp and what it dates), the assistant writing still at the foot.
 */
export function withShares(lines: readonly Line[], shares: readonly ChatShare[]): ChatLine[] {
  const out: ChatLine[] = [...lines];
  for (const share of [...shares].sort((a, b) => a.at - b.at)) {
    let to = 0;
    out.forEach((l, i) => {
      const at = l.kind === "share" ? l.share.at : lineAt(l);
      if (at !== null && at <= share.at) to = i + 1;
    });
    out.splice(to, 0, { kind: "share", key: `share-${share.id}`, share });
  }
  return out;
}
