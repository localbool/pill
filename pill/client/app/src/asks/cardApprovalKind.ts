// Which part of an ask is a share's approval (`cardApproval.ts`, which reads one whole): told by every list of asks. Pure.

import type { Row } from "@pill/sync";

const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const o = (v: unknown): Row => (v && typeof v === "object" ? (v as Row) : {});

/** The part's id and its options', as the hub's gate names them. */
export const CARD_APPROVAL_PART = "share";
export type ShareChoice = "allow_once" | "always" | "in_app_only" | "decline";
export const CHOICES: readonly string[] = ["allow_once", "always", "in_app_only", "decline"];

/** The ids of a part's options. */
export const optionIds = (part: unknown): string[] => (Array.isArray(o(o(part).spec).options) ? (o(o(part).spec).options as Row[]).map((x) => str(x.id)) : []);

/** Whether a part is a share's approval: the gate's own part, with the gate's options and no other. */
export function isCardApprovalPart(part: unknown): boolean {
  if (str(o(part).id) !== CARD_APPROVAL_PART || str(o(o(part).spec).kind) !== "choice") return false;
  const ids = optionIds(part);
  return ids.includes("allow_once") && ids.includes("in_app_only") && ids.includes("decline") && ids.every((id) => CHOICES.includes(id));
}
