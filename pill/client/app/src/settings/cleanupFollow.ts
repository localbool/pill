// Dictation's Cleanup card and the hub's row: when the card takes the row's harness, model and effort, and when it
// keeps what it shows. With Cleanup off a pick is the card's alone until the switch sends it, so the row must not put
// the hub's choice back over it unless that choice changed.
//
// The hub answers a save before the row it wrote reaches the device, and a row is written at its write's own revision
// (writeLane.ts). So a row that comes just after a save's answer may be that save's own echo, or an earlier one's:
// nothing the card does not know, and older than a pick made since. Solid runs an effect again on every run of its
// compute, even for the same value, so "the row came" never means "the choice changed" either.
//
// Pure: no page, no signals.

/** A choice as one value: the same for the same harness, model and effort. */
export const choiceKey = (harness: string, model: string, effort: string) => JSON.stringify([harness, model, effort]);

/** One save of the card's: the choice it said (null: none, as switching off says) and `enabled` where it is the switch's. */
export interface CleanupSave {
  choice: string | null;
  enabled?: boolean;
}

/** One card's reading of the row, made with the card. A row's `rev` is the revision it was last written at. */
export function cleanupFollow() {
  /** The choice the row last named, or is to name next: once a save held, what it sent. */
  let seen: string | undefined;
  /** The row's last revision: one that goes back is another hub's, or a hub restored. */
  let last = 0;
  /** The card's saves not yet answered, and the choice the row is to name once they are. */
  let out = 0;
  let sent: string | undefined;
  /** Whether the last save answered that said a choice was refused: `sent` then names what the hub never took. */
  let refused = false;
  /**
   * What the switch was last pressed to, and the last press the hub took: kept only until the row says it, so an old
   * press never stands in for the row under a later save.
   */
  let turned: boolean | null = null;
  let stood: boolean | null = null;
  /** The highest revision a save of the card's was applied at: a row below it does not hold them all. */
  let applied = 0;
  /**
   * The same of the saves that said a choice: a row at or below it names no choice the card does not know. None once
   * the card went back to the row. A save that said none is not counted: its row may name one made elsewhere.
   */
  let known = 0;
  /** No save out, and the row (at `rev`) holds every one that held: the row alone says whether Cleanup is on. */
  const settle = (rev: number) => {
    if (out === 0 && rev >= applied) turned = stood = null;
  };
  return {
    /** The row was read, naming `choice` at `rev`: whether the card takes it. */
    row(choice: string, rev: number): boolean {
      if (rev < last) applied = known = 0;
      last = rev;
      const moved = choice !== seen;
      // An older row come late says nothing of what the next is to name.
      if (rev >= known) seen = choice;
      settle(rev);
      return moved && out === 0 && rev > known;
    },
    /** `save` goes out. */
    sending(save: CleanupSave): void {
      if (save.choice !== null) sent = save.choice;
      else if (out === 0) sent = seen;
      out++;
      if (save.enabled !== undefined) turned = save.enabled;
    },
    /**
     * `save` answered: applied at `at`, or refused (null), with the row now naming `choice` at `rev`. Whether the card
     * takes the row: refused, it goes back to what the hub keeps; held, only where another choice was written since. A
     * pick refused before a switching off that held is still a refusal: switching off said no choice in its place.
     */
    answered(save: CleanupSave, at: number | null, choice: string, rev: number): boolean {
      out = Math.max(0, out - 1);
      if (save.choice !== null) refused = at === null;
      if (at !== null) {
        applied = Math.max(applied, at);
        if (save.choice !== null) known = Math.max(known, at);
        if (save.enabled !== undefined) stood = save.enabled;
      } else if (save.enabled !== undefined && turned === save.enabled) {
        // Only a press refused takes the press back: a pick refused leaves Cleanup as it was last turned.
        turned = stood;
      }
      if (out > 0) return false;
      settle(rev);
      const back = at === null || refused;
      refused = false;
      if (!back) {
        // The row still to come names what was sent: any other is a change made elsewhere, even back to what it was.
        seen = rev <= known ? sent : choice;
        return rev > known && choice !== sent;
      }
      // Back on the row, which may still be behind an earlier save that held: its echo is taken when it comes.
      known = 0;
      seen = choice;
      return true;
    },
    /** Whether Cleanup is on: as the switch was last pressed while the row (`on`, at `rev`) is behind that, else the row's. */
    on(on: boolean, rev: number): boolean {
      return turned !== null && (out > 0 || rev < applied) ? turned : on;
    },
  };
}
