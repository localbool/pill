// Whose wiki a screen shows: a project's (`#/p/<project>/wiki`), or a contact's (`#/assistant/wiki/<contact>`; the
// owner's `You` among them; a group holds none). One engine draws both (`Wiki.tsx`); this says, with nothing of a page
// in it, how each is named to the hub, where its screens are, and the one string that keys what the device keeps for
// it. A contact's wiki has no Hive Review, no Playbooks, no watched paths and no fixed Rules page: those are a
// project's (`projectOnly`).

import type { Place, Screen } from "../route";
import { CONTACT_WIKI_KEY } from "../md/imageRef";

export type WikiScope = { kind: "project"; project: string } | { kind: "contact"; contact: string };

export const projectWiki = (project: string): WikiScope => ({ kind: "project", project });
export const contactWiki = (contact: string): WikiScope => ({ kind: "contact", contact });

/** Whether a wiki is a project's: Hive Review, Playbooks, watched paths and the fixed Rules page are its alone. */
export const projectOnly = (s: WikiScope): boolean => s.kind === "project";

/** What every `wiki.*` command and read names its wiki with: `{ project }` or `{ contact }`, never both. */
export function scopeArgs(s: WikiScope): { project: string } | { contact: string } {
  return s.kind === "project" ? { project: s.project } : { contact: s.contact };
}

/**
 * One string for a wiki: a project's id as it is (what the device kept before contact wikis stays found), a contact's
 * `contact:` and its id. Keys what is kept per wiki (closed and opened sub-wikis, links read) and names a wiki where
 * only a string goes (a page's pictures: `md/imageRef.ts` `wikiOfKey` reads it back).
 */
export function scopeKey(s: WikiScope): string {
  return s.kind === "project" ? s.project : `${CONTACT_WIKI_KEY}${s.contact}`;
}

export function sameScope(a: WikiScope | null | undefined, b: WikiScope | null | undefined): boolean {
  return !!a && !!b && scopeKey(a) === scopeKey(b);
}

/** A wiki screen's place: the wiki's top, a page (`slug`) or a sub-wiki (`folder`, `""` the top's overview). */
export function wikiPlace(s: WikiScope, at: { slug?: string; folder?: string } = {}): Place {
  const screen: Screen = {
    kind: "wiki",
    ...(s.kind === "contact" ? { contact: s.contact } : {}),
    ...(at.slug ? { slug: at.slug } : at.folder !== undefined ? { folder: at.folder } : {}),
  };
  return { project: s.kind === "project" ? s.project : null, screen };
}

/** The wiki a place shows, when it shows one. */
export function scopeOfPlace(p: Place): WikiScope | null {
  if (p.screen.kind !== "wiki") return null;
  if (p.screen.contact) return contactWiki(p.screen.contact);
  return p.project ? projectWiki(p.project) : null;
}

/**
 * Where a contact's wiki goes back to: the contact's page in the Assistant. The owner's own page is kept by their first
 * channel (`you-0`); anyone else's by their id.
 */
export function contactPagePlace(contact: string, owner: boolean): Place {
  return { project: null, screen: { kind: "assistant", tab: "approved", sel: owner ? "you-0" : contact } };
}
