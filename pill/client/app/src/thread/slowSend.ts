// A new thread's first message the hub has not answered yet. Its line to the hub open, it is on its way: after a while
// that is said calmly, and only once the line drops or a long while passes with no word is it said the hub cannot be
// reached. Pure (timers only), so the node tests drive it with mocked timers.

/** A send the hub could not be asked about, or gave no word on for long: what was typed stays. */
export const UNREACHED = "Can't reach the hub. Your message is kept.";

/** A send still on its way over an open line: nothing is wrong yet. */
export const STILL_SENDING = "Taking longer than usual — still sending…";

/** How long a send goes unanswered before anything is said. */
export const SLOW_MS = 10_000;

/** How long a send goes unanswered over an open line before the hub is taken as out of reach. */
export const GIVE_UP_MS = 45_000;

export interface SlowSend {
  /**
   * The line opened or dropped while the send waits, or what was shown cleared: what this watch says of it now is
   * shown again (still sending over an open line; the hub out of reach once the line is down or 45s have passed).
   */
  line(open: boolean): void;
  /** Answered (or thrown): no more is said, and what this said is taken back while it is still shown. */
  done(): void;
  /**
   * Gone from the page, or watched no more (another send's watch took over): no more is said and nothing is taken back
   * now. What it said is remembered, so a later `done` still takes back its own words if they are still shown.
   */
  stop(): void;
}

/**
 * Watches one send. `open`: whether the line to the hub is open now. `say`: shows the words (or none, `""`). It never
 * says over another message being shown (an upload's refusal, an answer's reason): only over nothing or its own words,
 * and `line` says it again once that message clears. Taken back on `done` only while they are still this watch's own,
 * so an answer's own reason, said after, stays.
 */
export function watchSlowSend(o: { open: () => boolean; say: (text: string) => void; shown: () => string }): SlowSend {
  let stage: "quiet" | "slow" | "gone" | "over" = "quiet";
  let said = "";
  // Nothing shown, or this watch's own words: another message is never said over.
  const ours = () => {
    const shown = o.shown();
    return !shown || shown === said;
  };
  const say = (text: string) => {
    if (!ours()) return;
    said = text;
    o.say(text);
  };
  const slow = setTimeout(() => {
    if (stage !== "quiet") return;
    stage = "slow";
    say(o.open() ? STILL_SENDING : UNREACHED);
  }, SLOW_MS);
  const giveUp = setTimeout(() => {
    if (stage === "over" || stage === "gone") return;
    stage = "gone";
    say(UNREACHED);
  }, GIVE_UP_MS);
  // `said` is kept: a later `done` takes back its own words if they are still shown.
  const stop = () => {
    stage = "over";
    clearTimeout(slow);
    clearTimeout(giveUp);
  };
  return {
    line(open) {
      // Before the first while, nothing is said: a short drop that comes back says nothing. Past 45s the hub stays out
      // of reach, whatever the line does.
      if (stage !== "slow" && stage !== "gone") return;
      const next = stage === "gone" || !open ? UNREACHED : STILL_SENDING;
      if (next !== o.shown()) say(next);
    },
    done() {
      const was = said;
      stop();
      if (was && o.shown() === was) o.say("");
      said = "";
    },
    stop,
  };
}
