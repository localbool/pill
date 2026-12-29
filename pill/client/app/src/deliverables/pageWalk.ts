// The files a deliverable's own page steps through (wiki ux/deliverable-navigation), handed to it by what opened it. Each
// file is a page of its own, so the walk goes from the page left to the page opened: the same list all the way, on a file
// two threads share too, and drawn with no read to wait for. Kept nowhere else: a reload walks its thread's files.

import type { ThreadFiles } from "../thread/DeliverableCard";

export interface WalkRow {
  id: string;
  name: string;
  project: string | null;
  /** A page an agent wrote, at its own kind of address. */
  page?: boolean;
}

/** The Deliverables index's rows, as they stood when one was opened; `more`: there were older ones, not read. */
export interface IndexWalk {
  rows: readonly WalkRow[];
  more: boolean;
}

export interface PageWalk {
  /** The file it was handed on for. */
  id: string;
  index?: IndexWalk;
  thread?: ThreadFiles;
  /** Handed on by a step, never by the index as it opens the first: the focus is put in the bar. */
  stepped: boolean;
}

let handed: PageWalk | null = null;

/** The index opens `id` from among `rows`. */
export function walkFrom(id: string, index: IndexWalk): void {
  handed = { id, index, stepped: false };
}

/** A step to `id` along the same walk. */
export function walkOn(id: string, walk: Pick<PageWalk, "index" | "thread">): void {
  handed = { id, ...walk, stepped: true };
}

/** The walk that opened `id`, taken by its page alone: any other page opened lets go of it. */
export function takeWalk(id: string): PageWalk | null {
  const w = handed;
  handed = null;
  return w?.id === id ? w : null;
}
