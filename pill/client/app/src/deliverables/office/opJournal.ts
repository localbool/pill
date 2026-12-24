// The staged-operation journal: what an editor has staged but not saved, kept in `sessionStorage` under the revision
// it was made on (`deliverableId`, `baseRevisionId`, `baseSha256`), so a crashed engine, a reload or a refused save
// never drops it. Bounded (steps and bytes), quota-safe (a full or blocked storage is simply not written), and cleared
// on a successful save or an explicit discard. A journal for other bytes is never applied: its key names them.

import type { OfficePatch } from "./officeTypes";

export interface JournalKey {
  deliverableId: string;
  baseRevisionId: string | null;
  baseSha256: string | null;
}

/** One undo step: the operations one edit staged, and its words ("Edit B3"). */
export interface JournalStep {
  label: string;
  ops: OfficePatch[];
}

export interface JournalEntry {
  v: 1;
  steps: readonly JournalStep[];
  at: number;
}

/** What the journal needs of a `Storage`. */
export interface JournalStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Most steps journaled; an editor stops staging past it (and says so). */
export const JOURNAL_MOST_STEPS = 500;
/** Most characters one journal may take (about 2 MB of UTF-16). */
export const JOURNAL_MOST_CHARS = 1_000_000;

const PREFIX = "pill.office.journal:";

export function journalKey(k: JournalKey): string {
  return `${PREFIX}${k.deliverableId}:${k.baseRevisionId ?? "-"}:${k.baseSha256 ?? "-"}`;
}

function defaultStorage(): JournalStorage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    // A sandboxed frame or blocked storage.
    return null;
  }
}

export class OpJournal {
  private readonly key: string;
  constructor(
    key: JournalKey,
    private readonly storage: JournalStorage | null = defaultStorage(),
  ) {
    this.key = journalKey(key);
  }

  /** The steps journaled for these exact bytes, or none. A malformed entry is dropped. */
  load(): JournalStep[] {
    if (!this.storage) return [];
    let text: string | null = null;
    try {
      text = this.storage.getItem(this.key);
    } catch {
      return [];
    }
    if (!text) return [];
    try {
      const entry = JSON.parse(text) as Partial<JournalEntry>;
      if (entry.v !== 1 || !Array.isArray(entry.steps)) throw new Error("not a journal");
      const steps = entry.steps as readonly unknown[];
      return steps
        .filter((s): s is JournalStep => {
          const x = s as { label?: unknown; ops?: unknown } | null;
          return typeof x?.label === "string" && Array.isArray(x.ops) && x.ops.every((o: unknown) => typeof (o as { op?: unknown } | null)?.op === "string");
        })
        .slice(0, JOURNAL_MOST_STEPS);
    } catch {
      this.clear();
      return [];
    }
  }

  /**
   * Writes the steps; false when they could not be kept (too many, too large, or the storage is full or blocked):
   * the edits still stand in the editor, only a crash would lose them.
   */
  save(steps: readonly JournalStep[]): boolean {
    if (!this.storage) return false;
    if (steps.length === 0) {
      this.clear();
      return true;
    }
    if (steps.length > JOURNAL_MOST_STEPS) return false;
    const text = JSON.stringify({ v: 1, steps, at: Date.now() } satisfies JournalEntry);
    if (text.length > JOURNAL_MOST_CHARS) return false;
    try {
      this.storage.setItem(this.key, text);
      return true;
    } catch {
      return false;
    }
  }

  clear(): void {
    try {
      this.storage?.removeItem(this.key);
    } catch {
      // Nothing to clear.
    }
  }
}
