// Why a shown file did not open (`DeliverableView`), its reads' failure and its mint's kept apart, and a failed mint
// tried again by itself.
//
// One failure for both left a dead pane: a mint that failed (the line dropped as it asked for the address) said so, the
// next read (every `REREAD_MS`, or the new line's) landed and cleared it, and with the file and revision the same nothing
// minted again: no address, no trouble, the skeleton for good with nothing asked and no Retry (waves/active #22036). A
// read now clears only its own; a mint's failure stays (with its Retry) until a mint lands.
//
// A failed mint is tried again (`mintTries`, part of what a mint is for) by a new line, and by every read that lands while
// the view is behind (nothing drawn, or an older revision still drawn while its newer head's mint failed, `#24949` N3):
// a machine that was offline is back within a reread of coming back, never only once the member presses Try again
// (`#18388` PE1). While that try is out the failure stays, so the pane never flips from Try again to a skeleton every
// `REREAD_MS`; a try still out is never started over by the next read.
//
// Only a failure that can pass by itself is tried again with each read (`transientTrouble`: this device or its line, the
// file's machine away, an address that ran out, the hub's stream answering 502/503/504, the hub's own "…: try again", a
// node's read that timed out or went unanswered). One that stays (gone, refused, too large, the refusal over the line,
// words this app does not know) is never minted again every `REREAD_MS` while the file is open; a new line, or Try
// again, still tries it once (`#24173` PE1).
//
// A 502 stays bounded (`#24949` R4): the hub's stream answers it for any first piece its node did not give
// (`file_stream.rs`, `Source::Node`), so the file may be gone for good, not only its machine away. Each try mints a new
// ticket, and a node file's ticket reads its first byte before it is made (`node_source`): a failure that stays then
// comes back in the node's own words, which are not tried again. One 502 costs at most one mint more.

import { createEffect, createSignal, untrack } from "solid-js";
import { transientError } from "../files/explorer";
import { machineAway } from "./viewGuards";

export { machineAway };

/**
 * Whether a failure can pass by itself, so a read that lands tries the mint again: this device offline, its line
 * dropped, the file's machine away, an address that ran out, the hub's stream answering 502/503/504 (a machine that
 * went away mid-read, `file_stream.rs`, said by `localCopy`; bounded, as the header says), the hub's own "try again"
 * (access changed while the file was prepared), or a node's read that timed out or went unanswered, the words ending
 * its reason with no path in it (the Files reader's `transientError`: a path holding "timeout" is never one). Anything
 * else (gone, refused, too large, the refusal over the line, words this app does not know) waits for a new line or Try
 * again.
 */
export function transientTrouble(why: string | null | undefined): boolean {
  const r = (why ?? "").replace(/\s+/g, " ").trim();
  return /^offline$|^the line dropped$|address ran out|\(50[234]\)$|: try again$/i.test(r) || machineAway(r) || transientError(r);
}

export interface OpenTrouble {
  /** Why it did not open: the reads' failure first, else the mint's; null while none failed. */
  failed(): string | null;
  readFailed(): string | null;
  mintFailed(): string | null;
  setReadFailed(why: string | null): void;
  /**
   * A mint starts for `what` (the file and revision, never the try count): another's failure is not its trouble and is
   * cleared; the same one's stays, with its Retry, until this mint lands.
   */
  mintStarted(what: string): void;
  /** The mint for `what` failed. */
  mintRejected(what: string, why: string): void;
  /** A mint landed: the mint failed no more. */
  mintLanded(): void;
  /**
   * A read landed: a mint that failed for a reason that can pass (`transientTrouble`), with the view behind (nothing
   * drawn, or an older revision) and no try out, is tried again (`mintTries` one more).
   */
  retryMint(): void;
  /** Counts the mints tried again for the same file and revision: part of the mint's key, so one more mints again. */
  mintTries(): number;
  /** Starts over (another file, or Retry): no failure of either. */
  clear(): void;
}

/**
 * Whether a view is behind what it is to draw (`#24949` N3): it has its file (`key`, the mint's key, is not empty) and
 * draws nothing, or what it draws was minted for another key: an older revision still drawn while its newer head's mint
 * failed. One that draws its key's mint is not behind.
 */
export function behindMint(key: string, shown: { key: string } | null | undefined): boolean {
  return key !== "" && shown?.key !== key;
}

/**
 * The trouble of one view. `link`: the hub's line count (`sync.ts`), one more each time a line opens. `behind`: whether
 * the view has its file but does not draw what it last minted for (`behindMint`: nothing drawn, or an older revision):
 * a new line then mints again when the last mint failed, even with a try out (it went over the line that dropped).
 */
export function openTrouble(link: () => number, behind: () => boolean): OpenTrouble {
  const [readFailed, setReadFailed] = createSignal<string | null>(null, { ownedWrite: true });
  const [mintFailed, setMintFailed] = createSignal<string | null>(null, { ownedWrite: true });
  const [mintTries, setMintTries] = createSignal(0, { ownedWrite: true });
  /** What the failed mint was for, and whether a mint is out now. */
  let failedFor: string | null = null;
  let out = false;
  /** `line`: a new line, which tries any failure again (even with a try out); a read tries only one that can pass. */
  const again = (line: boolean) => {
    const why = untrack(mintFailed);
    if (!untrack(behind) || why === null || (out && !line)) return;
    if (!line && !transientTrouble(why)) return;
    setMintTries((n) => n + 1);
  };
  createEffect(link, () => again(true), { defer: true });
  return {
    failed: () => readFailed() ?? mintFailed(),
    readFailed,
    mintFailed,
    setReadFailed: (why) => void setReadFailed(why),
    mintStarted: (what) => {
      out = true;
      if (what !== failedFor) {
        failedFor = null;
        setMintFailed(null);
      }
    },
    mintRejected: (what, why) => {
      out = false;
      failedFor = what;
      setMintFailed(why);
    },
    mintLanded: () => {
      out = false;
      failedFor = null;
      setMintFailed(null);
    },
    retryMint: () => again(false),
    mintTries,
    clear: () => {
      out = false;
      failedFor = null;
      setReadFailed(null);
      setMintFailed(null);
    },
  };
}
