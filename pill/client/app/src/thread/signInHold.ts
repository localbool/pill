// The sign-in a thread's verification card runs (VerificationCard.tsx), held as Settings' own panel holds one
// (`holdAccount`): its link does not take the member to Settings, and its return is listened for here. Only while the card
// shows that sign-in under way: the card itself stays made once it is dismissed, once the account is signed in again, and
// with its pane out of sight, and then holds nothing. But until its start is answered it is held through all of these: its
// link is on its way still, and come to nothing that holds it would take the member to Settings from wherever they are.

import { createEffect, createMemo } from "solid-js";
import type { Accessor } from "solid-js";
import { holdAccount } from "../settings/accountCapture";
import type { VerifyStep } from "./verification";

export interface SignInShown {
  /** The account signed in to; "" while the hub has none. */
  account: Accessor<string>;
  /** Reconnect was pressed here, and `stop` says that it is over. */
  signingIn: Accessor<boolean>;
  /** Asked of the hub and not answered yet: its link comes before the answer does. */
  starting: Accessor<boolean>;
  stop: () => void;
  step: Accessor<VerifyStep>;
  dismissed: Accessor<boolean>;
  /** A pool's account: nothing of the card is drawn. */
  pooled: Accessor<boolean>;
  /** It lapsed or was turned away: only Try again is left. */
  ended: Accessor<boolean>;
  /** The card's pane is out of sight (parked.ts). */
  parked: Accessor<boolean>;
}

export function holdSignIn(s: SignInShown): void {
  // Over for good: a later failure's card, drawn in this one's place, starts from its own first step.
  createEffect(
    () => s.signingIn() && (s.dismissed() || s.step() !== "signin"),
    (over) => void (over && s.stop()),
  );
  const shown = () => s.signingIn() && s.step() === "signin" && !s.dismissed() && !s.pooled() && !s.ended() && !s.parked();
  const held = createMemo(() => (s.starting() || shown() ? s.account() : ""));
  createEffect(held, (name) => (name ? holdAccount(name) : undefined));
}
