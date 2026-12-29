// A contact's and a group's name as drawn (section 1.5, R5; G44): a group with no title of its own, or one whose only
// name is a number or one of its own ids, reads "Group chat", never one member's number. Pure, with no screen behind
// it: the chat and the Assistant read these through `parts.ts`, and a Back's words (`shell/backLabel.ts`) read them here.

import type { Row } from "@pill/sync";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/chat";

const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

/** A group with no title of its own is called what it is, never by one member's number. */
export const GROUP_CHAT = (): string => t("chat.groupChat");

/** Who someone in a group is when nothing names them and their handle is a provider's own id (`opaqueAddress`). */
export const SOMEONE = (): string => t("chat.someone");

/**
 * An address that is a provider's own id for an account, never shown: any of kind `user_id` (Telegram's numeric ids,
 * WhatsApp's `user:…`), or one written `user:…`.
 */
export const opaqueAddress = (a: { kind?: unknown; address?: unknown } | null | undefined): boolean => !!a && (str(a.kind) === "user_id" || /^user:/i.test(str(a.address).trim()));

/** Whether a contact is a group on a channel (or on any, with none named): its address there is a `group_id`. */
export function isGroup(contact: Row | null | undefined, channel?: string): boolean {
  const all = (contact?.addresses as Row[] | undefined) ?? [];
  return all.some((a) => str(a.kind) === "group_id" && (!channel || str(a.channel) === channel));
}

/** A title that is only a number (a member's phone, a provider's id) is no title. */
const numberLike = (t: string): boolean => /^\+?[\d\s\-().]{6,}$/.test(t) || /^-?\d+$/.test(t);

/**
 * A contact's or a request's name as drawn: its own; for a group with none, or one whose only name is a number or one
 * of its own ids (`ids`), "Group chat"; for a person with none, the address they wrote from.
 */
export function nameShown(name: string | null | undefined, group: boolean, address?: string | null, ids: readonly string[] = []): string {
  const n = (name ?? "").trim();
  if (group) return n && !numberLike(n) && !ids.includes(n) ? n : GROUP_CHAT();
  return n || (address ?? "").trim();
}

/** A contact's or a group's name in its chat: `nameShown`, with the group's own addresses as ids that are no title. */
export function chatTitle(contact: Row | null | undefined, channel?: string): string {
  const own = ((contact?.addresses as Row[] | undefined) ?? []).map((a) => str(a.address));
  const group = isGroup(contact, channel);
  return group ? nameShown(str(contact?.name), true, null, own) : str(contact?.name).trim();
}
