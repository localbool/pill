// A thread's versions (`thread.edit`): which transcript pieces each shows,
// and where its `1 of 2` switchers sit. The same rules as the record's
// `ThreadVersion::shows` (crates/proto/src/rows.rs).

import type { Json, Row } from "./frames.js";

export interface Version {
  n: number;
  parent: number;
  edited?: number | null;
  from?: number | null;
  until?: number | null;
  message?: string | null;
  text?: string;
}

/** A thread row's versions; none for a thread never edited. */
export function versionsOf(row: Row | null | undefined): Version[] {
  const v = row?.versions as Json | undefined;
  return Array.isArray(v) ? (v as unknown as Version[]) : [];
}

/** The newest version: the one that runs. */
export function currentVersion(versions: Version[]): number {
  return versions.reduce((m, v) => Math.max(m, v.n), 1);
}

/** Whether version `n` shows piece `seq`. A thread never edited shows every piece. */
export function shows(versions: Version[], n: number, seq: number): boolean {
  if (versions.length === 0) return true;
  let below = Number.MAX_SAFE_INTEGER;
  let at = n;
  for (let step = 0; step <= versions.length; step++) {
    const v = versions.find((x) => x.n === at);
    if (!v) return false;
    if (v.from !== null && v.from !== undefined) {
      const until = v.until ?? Number.MAX_SAFE_INTEGER;
      if (seq >= v.from && seq <= until && seq < below) return true;
    }
    if (!v.parent) return false;
    below = Math.min(below, v.edited ?? 0);
    at = v.parent;
  }
  return false;
}

/** Version `n` and the versions above it, nearest first. */
export function lineage(versions: Version[], n: number): number[] {
  const out: number[] = [];
  for (let at: number | undefined = n; at && !out.includes(at); at = versions.find((v) => v.n === at)?.parent) out.push(at);
  return out;
}

/** A switcher on a member's message: the versions to choose between there, and which is shown. */
export interface Switcher {
  options: number[];
  at: number;
}

/**
 * Where version `shown` puts its switchers: on each edited message it still
 * shows (the original, then its edits), and on the first message of each
 * edit it shows. `members` are the seqs of the member's messages on screen.
 */
export function switchers(versions: Version[], shown: number, members: number[]): Map<number, Switcher> {
  const out = new Map<number, Switcher>();
  if (versions.length === 0) return out;
  const group = (parent: number, edited: number) => [
    parent,
    ...versions
      .filter((v) => v.parent === parent && v.edited === edited)
      .map((v) => v.n)
      .sort((a, b) => a - b),
  ];
  const up = lineage(versions, shown);
  const sorted = [...members].sort((a, b) => a - b);
  for (const n of up) {
    const v = versions.find((x) => x.n === n);
    if (!v || !v.parent || v.edited === null || v.edited === undefined) continue;
    const options = group(v.parent, v.edited);
    const from = v.from;
    const first = from === null || from === undefined ? undefined : sorted.find((s) => s >= from && shows(versions, shown, s));
    if (first !== undefined) out.set(first, { options, at: options.indexOf(n) });
  }
  for (const seq of sorted) {
    if (out.has(seq) || !shows(versions, shown, seq)) continue;
    for (const p of up) {
      if (versions.some((v) => v.parent === p && v.edited === seq)) {
        const options = group(p, seq);
        out.set(seq, { options, at: options.indexOf(p) });
        break;
      }
    }
  }
  return out;
}
