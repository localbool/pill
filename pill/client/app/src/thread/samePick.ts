// Whether two reads of the page's selection are the same selection: the same
// words between the same two points. `selectionchange` fires for many reasons
// that leave the selection as it was (a re-read, a click inside it); each read
// is a fresh object, so a pick is never told by its identity.

/** A selection as read: its words and where it starts and ends. */
export interface Span {
  text: string;
  from: unknown;
  fromAt: number;
  to: unknown;
  toAt: number;
}

/** The same words between the same points; nothing is the same as nothing. */
export function samePick(a: Span | null | undefined, b: Span | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return a.text === b.text && a.from === b.from && a.fromAt === b.fromAt && a.to === b.to && a.toAt === b.toAt;
}
