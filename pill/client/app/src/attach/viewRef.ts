// Whether a message may name a View (`spg_…`) as a reference: only on a hub that said both `view_ref` (it can take one) and
// `feat:view_references` (it offers it) in its welcome. One from before `view_ref` knows no such kind, and refuses the whole message that carries one, so there a View is offered nowhere (the @
// list, Attach reference, a drag), and a chip of one still in a draft (written while another hub was on the line) goes as
// its ID. A leaf that knows no engine, as `noticeRef.ts` is: `features.ts`, which holds the hub's word, tells it here.

import { ULID_BODY } from "../ids";

let offered: () => boolean = () => false;

/** Says how to ask whether the hub takes a View as a reference; until it is said, it does not. */
export function viewRefOfferedBy(ask: () => boolean): void {
  offered = ask;
}

/** Whether a message to the hub this screen is on may name a View. */
export const viewRefOffered = (): boolean => offered();

// In either case, as the hub reads one: a chip written by hand may be in small letters.
const CHIP = new RegExp(`\\[\\[pill:ref:view:spg_(${ULID_BODY})\\]\\]`, "gi");

/** Words with each View's chip in them as its ID alone (as the record writes it), where the hub reads no such chip. */
export const plainViewChips = (text: string): string => (viewRefOffered() ? text : text.replace(CHIP, (_, ulid: string) => `spg_${ulid.toUpperCase()}`));

/**
 * What a message carries, as the hub takes it: unchanged where it takes a View; else no reference to one, each said by
 * its ID in the words (in place of its chip; one listed under the words, after them).
 */
export function withoutViewRefs<R extends { kind: string; id: string }>(text: string, refs: R[]): { text: string; refs: R[] } {
  if (viewRefOffered()) return { text, refs };
  const words = plainViewChips(text);
  const said = refs.filter((r) => r.kind === "view" && !words.includes(r.id)).map((r) => r.id);
  return { text: [words, ...said].filter(Boolean).join("\n"), refs: refs.filter((r) => r.kind !== "view") };
}
