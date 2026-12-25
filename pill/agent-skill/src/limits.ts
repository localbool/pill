// What may go up through a relay at once (`client/sync/src/pace.ts`): past what it holds of a stream it cuts the line.

import { NARROW_FRAGMENT, RELAY_MESSAGE_MOST, RELAY_MESSAGE_MOST_WIDE, relayCost } from "../../client/sync/src/pace.js";

/** The largest message a relay takes whose frames carry `fragment` bytes. */
export function relayMost(fragment: number): number {
  const most = fragment > NARROW_FRAGMENT ? RELAY_MESSAGE_MOST_WIDE : RELAY_MESSAGE_MOST;
  return most - (relayCost(most) - most);
}

/** The most of a file one piece holds through such a relay, with room for it to go as base64 to an older hub. */
export const relayPiece = (fragment: number): number => (fragment > NARROW_FRAGMENT ? 1024 * 1024 : 512 * 1024);
