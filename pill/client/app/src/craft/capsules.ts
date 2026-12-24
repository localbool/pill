// The capsules a project's icon can be: the record's own (`pill_proto::CAPSULES`, kept as a glyph is), so the one chosen is
// the same on every device, and one an agent proposes is one the member can keep. A hub that offers them (`which.ts`)
// keeps them. Drawn small from pictures made once (`art/`), never on the GPU.

import type { Row } from "@pill/sync";
import { crafted } from "./which";

/** In the order they stand in the ring. */
export const CAPSULES = [
  ["moss", "Moss capsule"],
  ["porcelain", "Porcelain capsule"],
  ["cobalt", "Cobalt capsule"],
  ["butter", "Butter capsule"],
  ["ink", "Ink capsule"],
  ["lilac", "Lilac capsule"],
  ["plum", "Plum capsule"],
  ["celadon", "Celadon capsule"],
] as const;
export type CapsuleId = (typeof CAPSULES)[number][0];
const PRE = "capsule_";
const known = (id: string): id is CapsuleId => CAPSULES.some(([k]) => k === id);

export const capsuleIcon = (id: CapsuleId): Row => ({ kind: "glyph", glyph: PRE + id });
/**
 * The capsule an icon is, or none: a picture, another glyph, or the name's first letter. None at all while capsules are
 * off (`which.ts`): the hub may have given a proposed project one, and it is then drawn as its first letter, as before.
 */
export function capsuleOf(icon: unknown): CapsuleId | null {
  if (!crafted()) return null;
  const g = (icon as { kind?: unknown; glyph?: unknown } | null | undefined) ?? {};
  const name = g.kind === "glyph" && typeof g.glyph === "string" && g.glyph.startsWith(PRE) ? g.glyph.slice(PRE.length) : "";
  return known(name) ? name : null;
}
/** An icon as it is shown: a capsule while capsules are off is none, so the first letter is what is chosen, and drawn. */
export const shownIcon = <T,>(icon: T): T | null => {
  const g = icon as { kind?: unknown; glyph?: unknown } | null | undefined;
  return !crafted() && g?.kind === "glyph" && String(g.glyph).startsWith(PRE) ? null : icon;
};
export const capsuleLabel = (id: CapsuleId): string => CAPSULES.find(([k]) => k === id)![1];

/** Its two pictures, for a dark page and a light one: the page's style takes the one it needs (`.pic.cap`, craft.css). */
export const capsuleArt = (id: CapsuleId): Record<string, string> => ({
  "--cap-dark": `url("${new URL(`./art/${id}-dark.webp`, import.meta.url).href}")`,
  "--cap-light": `url("${new URL(`./art/${id}-light.webp`, import.meta.url).href}")`,
});
