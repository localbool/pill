// The capsule at the head of a project an agent proposes, in its thread and in Inbox (`ProjectSetupEditor.tsx`,
// `ProposalEditor.tsx`): the one it was proposed with (the hub gives it one where the agent chose no icon), its name on
// it, the others half in sight to either side. Brought in by hand, one is the member's edit of the icon, as any other.
// Said yes to, it leaves the card for the head of the project's Project setup discussion, where the yes takes the member
// (`setupPush.ts`); should they stay where they are, for its place on the rail. With another kind of icon there is none.

import { Show, createEffect, onCleanup, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { RingStage } from "../craft/RingStage";
import { drawnWhile } from "../craft/drawnWhile";
import type { RingHandle } from "../craft/RingStage";
import { capsuleIcon, capsuleOf } from "../craft/capsules";
import type { CapsuleId } from "../craft/capsules";
import { sendCapsule } from "../craft/flight";
import { homePlace, leaving, nod } from "../craft/rail";
import { LEN, setupPlace } from "../craft/SetupHead";
import { fetchAsk } from "./askRow";
import { setupMade } from "./askEdits";
import { phone } from "../route";

const str = (v: unknown): string => (typeof v === "string" ? v : "");
interface Shown {
  ring: () => RingHandle | null;
  name: () => string;
}
const shown = new Map<string, Shown>();
const key = (ask: string, part: string) => `${ask}\u0001${part}`;

/** How long the setup discussion is waited for once the project is made (`setupPush.ts` waits as long for this copy of it). */
const SETUP_MS = 4_000;

/**
 * The card is said yes to: its capsule is in the air until there is a place for it. Told how the yes went: refused, it is
 * back in the card; taken, the ask names what it made, and the first of its two places on show is where it goes.
 */
export function capsuleLeaves(ask: string, part: string): ((why: string | null) => void) | null {
  const s = shown.get(key(ask, part));
  const ring = s?.ring();
  const from = ring?.at();
  // it may be above the fold, its answer at the card's foot: it comes from there all the same
  if (!s || !ring || !from) return null;
  from.y = Math.min(innerHeight + from.len, Math.max(-from.len, from.y));
  let made: { project: string; thread: string | null } | null = null;
  let since = 0;
  /** Once it goes to one of them it goes there. */
  let home = false;
  ring.hide(true);
  const fly = sendCapsule({
    finish: ring.finish(),
    print: s.name().trim(),
    from,
    patience: 8,
    most: LEN,
    to: () => {
      if (!made) return null;
      const setup = home ? null : setupPlace(made.project);
      if (setup) return setup;
      if (made.thread && !home && Date.now() - since < SETUP_MS) return null;
      home = true;
      const at = homePlace(made.project);
      return at && { ...at, into: phone() };
    },
    landed: () => {
      leaving(null);
      if (made && home) nod(made.project);
    },
  });
  /** It never went: it is the card's again. */
  const back = () => {
    fly.off();
    ring.hide(false);
  };
  return (why) => {
    if (why) return back();
    void fetchAsk(ask, "fresh").then((row) => {
      made = setupMade(((row?.parts as Row[] | undefined) ?? []).find((x) => str(x.id) === part));
      since = Date.now();
      // nothing is made yet: its ask is answered as one, with more of it to answer
      if (!made) return back();
      // it came down before this was known (nothing to draw it with, less motion, a slow hub): what was made is on show
      if (!fly.over()) leaving(made.project);
    }, back);
  };
}

export function CapsuleHead(props: { ask: string; part: string; name: string; icon: Row | null; disabled?: boolean; onIcon: (icon: Row) => void }): JSX.Element {
  let ring: RingHandle | null = null;
  const chosen = () => capsuleOf(props.icon);
  const on = drawnWhile(() => !!chosen());
  const k = untrack(() => key(props.ask, props.part));
  const me: Shown = { ring: () => ring, name: () => props.name };
  shown.set(k, me);
  createEffect(
    () => chosen(),
    (c) => {
      if (c) ring?.pick(c);
    },
  );
  onCleanup(() => shown.get(k) === me && shown.delete(k));
  return (
    <Show when={on()}>
      <RingStage
        class="in-card"
        name={props.name}
        start={untrack(chosen)}
        peek
        surface="auto"
        disabled={props.disabled}
        ref={(h) => (ring = h)}
        onPick={(f, byHand) => byHand && props.onIcon(capsuleIcon(f.id as CapsuleId))}
      />
    </Show>
  );
}
