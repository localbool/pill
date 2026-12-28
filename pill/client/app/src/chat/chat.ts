// A channel conversation (board 10k): one contact on one channel. Its
// threads are the ones the hub made for that contact there (`origin:
// {kind: channel, channel, contact}`), one for each time the conversation
// started fresh. The words here are the record's: a style is a preset and
// the member's own instructions, and a contact's own style on a channel
// holds over the channel's, which holds over `texting`, the default
// (`style_for`).

import type { Row } from "@pill/sync";
import { str } from "../ui";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/chat";

export type Preset = "texting" | "casual" | "direct" | "custom";
export interface Style {
  preset: Preset;
  instructions?: string;
}

/** The four presets, on every channel, each with its one example line (16a's style part). */
export const PRESETS: ReadonlyArray<{ value: Preset; name: string; example: string }> = [
  { value: "texting", get name() { return t("chat.style.texting"); }, get example() { return t("chat.style.textingSay"); } },
  { value: "casual", get name() { return t("chat.style.casual"); }, get example() { return t("chat.style.casualSay"); } },
  { value: "direct", get name() { return t("chat.style.direct"); }, get example() { return t("chat.style.directSay"); } },
  { value: "custom", get name() { return t("chat.style.custom"); }, get example() { return t("chat.style.customSay"); } },
];

/**
 * The hub's default: a channel with no style set is written in it, and so is a
 * contact when neither it nor its channel has one.
 */
export const DEFAULT_PRESET: Preset = "texting";
export const DEFAULT_STYLE: Readonly<Style> = Object.freeze({ preset: DEFAULT_PRESET });

export const presetName = (p: string | null | undefined): string =>
  (PRESETS.find((x) => x.value === p) ?? PRESETS.find((x) => x.value === DEFAULT_PRESET))!.name;

/** A style as the record keeps it, or none. */
export function styleOf(v: unknown): Style | null {
  const s = v as Row | null | undefined;
  if (!s || typeof s !== "object") return null;
  const preset = str(s.preset) as Preset;
  if (!PRESETS.some((x) => x.value === preset)) return null;
  const instructions = str(s.instructions).trim();
  return instructions ? { preset, instructions } : { preset };
}

/** A contact's own style and voice on a channel, if they have one. */
export function ownOn(contact: Row | null | undefined, channel: string): { style: Style | null; voice: string } {
  const own = ((contact?.channels as Row[] | undefined) ?? []).find((c) => str(c.channel) === channel);
  return { style: styleOf(own?.style), voice: str(own?.voice) };
}

/** The style that holds for a contact on a channel: theirs, else the channel's, else texting. */
export function styleFor(contact: Row | null | undefined, channel: Row | null | undefined): Style {
  return ownOn(contact, str(channel?.name)).style ?? styleOf(channel?.style) ?? DEFAULT_STYLE;
}

/** The contact's address on a channel. */
export function addressOn(contact: Row | null | undefined, channel: string): string {
  return str(((contact?.addresses as Row[] | undefined) ?? []).find((a) => str(a.channel) === channel)?.address);
}

/** A chat's key in the address: the channel and the contact. */
export interface ChatKey {
  channel: string;
  contact: string;
}

export function originOf(t: Row | null | undefined): ChatKey | null {
  const o = t?.origin as Row | null | undefined;
  if (!o || o.kind !== "channel") return null;
  const channel = str(o.channel);
  const contact = str(o.contact);
  return channel && contact ? { channel, contact } : null;
}

export interface Chat extends ChatKey {
  /** Its threads, newest first. */
  threads: Row[];
  last: number;
}

/** Threads that came from a contact on a channel, gathered into chats, the latest first. */
export function chatsOf(threads: Row[]): Chat[] {
  const by = new Map<string, Chat>();
  for (const t of threads) {
    const k = originOf(t);
    if (!k || t.state === "archived") continue;
    const id = `${k.channel}\u0001${k.contact}`;
    let c = by.get(id);
    if (!c) by.set(id, (c = { ...k, threads: [], last: 0 }));
    c.threads.push(t);
    c.last = Math.max(c.last, Number(t.last_at ?? 0));
  }
  for (const c of by.values()) c.threads.sort((a, b) => Number(b.created_rev ?? 0) - Number(a.created_rev ?? 0));
  return [...by.values()].sort((a, b) => b.last - a.last);
}

/**
 * A channel's mark, by the plugin that runs it: drawn only for the ones
 * pill.dev knows the look of. Any other channel is its name alone.
 */
export function channelMark(channel: Row | null | undefined): string | null {
  const p = `${str(channel?.plugin)} ${str(channel?.kind)}`.toLowerCase();
  return /sendblue|linq|photon|imessage/.test(p) ? "mk-imessage" : null;
}

/** A contact since removed, whose conversation stays: what it is listed under. */
export const REMOVED = (): string => t("chat.removed");

/**
 * Whether a contact id from the route is one the hub parses (`ContactId`, `ids.rs`): `ctc_` and a ULID (Crockford, 26,
 * the first at most 7). A hub sent one it cannot parse drops the line, so nothing is asked of it with a malformed one.
 */
export function isContactId(id: string): boolean {
  return /^ctc_[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(id);
}

/** A person's first letter, for the round mark beside their name. */
export const initial = (name: string): string => (name.trim()[0] ?? "?").toUpperCase();
