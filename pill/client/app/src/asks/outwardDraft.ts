// An outward draft (`PartSpec::OutwardDraft`, NI-P3): an email, a calendar invite or a message an integration sends
// once the member approves it, edited in place first. Here, the pure reading of such a part, the member's edit of it
// and the patch that edit sends (`ask.edit`, `kind: "outward_draft"`): recipients, subject and body as typed, and the
// attachments taken off by their place in the list (0-based `remove_attachments`), so an edit never names an
// attachment or a Deliverable the hub did not put there. The hub sends what it holds once the answer is yes. Pure.

import { clean, idOf, readFacts } from "./preflightApproval";
import type { Fact } from "./preflightApproval";

type Obj = Record<string, unknown>;
const s = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const o = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export const OUTWARD_DRAFT = "outward_draft";

export type OutwardChannel = "email" | "calendar_invite" | "message";

/** The record's bounds (`PartSpec::missing`), checked here before an edit goes. */
export const MOST_RECIPIENTS = 32;
export const MOST_RECIPIENT = 254;
export const MOST_SUBJECT = 300;
export const MOST_BODY = 64_000;

export interface OutwardAttachment {
  /** Its place in the part's own list, as the hub counts it (`remove_attachments`): kept even past a nameless entry. */
  index: number;
  name: string;
  deliverable: string;
  attachment: string;
  mediaType: string;
  size: number | null;
}

export interface OutwardDraft {
  channel: OutwardChannel;
  to: string[];
  cc: string[];
  subject: string;
  body: string;
  fromLabel: string;
  integration: string;
  profile: string;
  attachments: OutwardAttachment[];
  /** How many attachments the part holds on the wire, named or not: what an index is checked against. */
  attachmentCount: number;
  eventMeta: Fact[];
  outwardKind: string;
  outwardActionId: string;
  editedByMember: boolean;
}

/** Characters as the record counts them (Unicode scalar values), never UTF-16 units. */
export const chars = (v: string): number => [...v].length;

/** A body as it was written: its lines kept, control characters other than a line break or a tab gone. */
const bodyOf = (v: unknown): string =>
  [
    ...s(v)
      .replace(/\r\n?/g, "\n")
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ""),
  ]
    .slice(0, MOST_BODY)
    .join("");

const recipientsOf = (v: unknown): string[] =>
  list(v)
    .map((r) => clean(r, MOST_RECIPIENT))
    .filter(Boolean)
    .slice(0, MOST_RECIPIENTS);

function readAttachment(raw: unknown, index: number): OutwardAttachment | null {
  const r = o(raw);
  const name = clean(r.name, 160);
  if (!name) return null;
  const size = typeof r.size === "number" && Number.isFinite(r.size) && r.size >= 0 ? Math.trunc(r.size) : null;
  return { index, name, deliverable: idOf(r.deliverable), attachment: idOf(r.attachment), mediaType: clean(r.media_type, 80), size };
}

export function readOutwardDraft(spec: unknown, part?: unknown): OutwardDraft {
  const x = o(spec);
  const ch = s(x.channel);
  return {
    channel: ch === "calendar_invite" || ch === "message" ? ch : "email",
    to: recipientsOf(x.to),
    cc: recipientsOf(x.cc),
    subject: clean(x.subject, MOST_SUBJECT),
    body: bodyOf(x.body),
    fromLabel: clean(x.from_label, 160),
    integration: clean(x.integration_id, 128),
    profile: clean(x.profile, 120),
    // Indexed on the wire list first, then the nameless left out: an index always names the hub's own entry.
    attachments: list(x.attachments)
      .slice(0, 16)
      .map((a, i) => readAttachment(a, i))
      .filter((a): a is OutwardAttachment => !!a),
    attachmentCount: Math.min(16, list(x.attachments).length),
    eventMeta: readFacts(x.event_meta, 8),
    outwardKind: clean(x.outward_kind, 64),
    outwardActionId: idOf(x.outward_action_id),
    editedByMember: o(part).edited_by_member === true,
  };
}

export const isOutwardDraftSpec = (spec: unknown): boolean => s(o(spec).kind) === OUTWARD_DRAFT;
export const isOutwardDraftPart = (part: unknown): boolean => isOutwardDraftSpec(o(part).spec);

/** The channel, as its chip names it. */
export const channelWord = (c: OutwardChannel): string => (c === "calendar_invite" ? "Calendar invite" : c === "message" ? "Message" : "Email");

/** Its send button. */
export const sendLabel = (c: OutwardChannel): string => (c === "calendar_invite" ? "Send invite" : c === "message" ? "Send message" : "Send email");

/** Its heading where the asker gave no question of their own. */
export const draftHeading = (c: OutwardChannel): string => (c === "calendar_invite" ? "Send this invite?" : c === "message" ? "Send this message?" : "Send this email?");

/** What a row in Inbox prints for one: no tick, it is read and sent from its ask. */
export const OUTWARD_ROW = "Review draft";

/** The member's edit of a draft, as it stands: what each field reads now, and the attachments taken off (by index). */
export interface DraftEdit {
  to: string[];
  cc: string[];
  subject: string;
  body: string;
  removed: number[];
}

/** An edit that changes nothing yet: the draft as the hub holds it. */
export const editOf = (d: Pick<OutwardDraft, "to" | "cc" | "subject" | "body">): DraftEdit => ({ to: [...d.to], cc: [...d.cc], subject: d.subject, body: d.body, removed: [] });

/** Addresses typed into a field: split at commas, semicolons, spaces and line breaks, trimmed, each once. */
export function splitRecipients(text: string): string[] {
  const out: string[] = [];
  for (const r of text.split(/[,;\s]+/)) {
    const t = clean(r, MOST_RECIPIENT);
    if (t && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out;
}

/** A list with typed addresses added, each once, at most `MOST_RECIPIENTS`. */
export function addRecipients(was: readonly string[], text: string): string[] {
  const out = [...was];
  for (const r of splitRecipients(text)) if (!out.some((x) => x.toLowerCase() === r.toLowerCase())) out.push(r);
  return out.slice(0, MOST_RECIPIENTS);
}

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Whether an edit differs from the draft it was made on (its body trimmed, as the hub keeps it). */
export const editDirty = (d: Pick<OutwardDraft, "to" | "cc" | "subject" | "body">, e: DraftEdit): boolean =>
  !same(d.to, e.to) || !same(d.cc, e.cc) || d.subject !== e.subject.trim() || d.body.trim() !== e.body.trim() || e.removed.length > 0;

/**
 * The `ask.edit` patch an edit sends: only the fields it changed, attachments removed by their 0-based place among the
 * draft's (in range, each once, in order). None when it changes nothing.
 */
export function draftPatch(d: Pick<OutwardDraft, "to" | "cc" | "subject" | "body" | "attachmentCount">, e: DraftEdit): Record<string, unknown> | null {
  const patch: Record<string, unknown> = { kind: OUTWARD_DRAFT };
  if (!same(d.to, e.to)) patch.to = [...e.to];
  if (!same(d.cc, e.cc)) patch.cc = [...e.cc];
  if (d.subject !== e.subject.trim()) patch.subject = e.subject.trim();
  // The hub trims the body: one that differs only in its spaces is no change, and goes trimmed.
  if (d.body.trim() !== e.body.trim()) patch.body = e.body.trim();
  const removed = [...new Set(e.removed.filter((i) => Number.isInteger(i) && i >= 0 && i < d.attachmentCount))].sort((a, b) => a - b);
  if (removed.length) patch.remove_attachments = removed;
  return Object.keys(patch).length > 1 ? patch : null;
}

/** Why an edit cannot go yet, in a few words; "" when it can (the record's own bounds). */
export function editFault(e: DraftEdit): string {
  if (!e.to.length) return "Add a recipient";
  if (e.to.length > MOST_RECIPIENTS || e.cc.length > MOST_RECIPIENTS) return `At most ${MOST_RECIPIENTS} recipients`;
  if ([...e.to, ...e.cc].some((r) => chars(r) > MOST_RECIPIENT)) return "Recipient too long";
  const subject = e.subject.trim();
  if (!subject) return "Add a subject";
  if (chars(subject) > MOST_SUBJECT) return `Subject over ${MOST_SUBJECT} characters`;
  if (/[\u0000-\u001f\u007f]/.test(subject)) return "Subject on one line";
  if (!e.body.trim()) return "Add a message";
  if (chars(e.body.trim()) > MOST_BODY) return "Message too long";
  return "";
}

/** A file's size, short: `840 B`, `12 KB`, `3.4 MB`. */
export function sizeWords(bytes: number | null): string {
  if (bytes === null) return "";
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(bytes < 10_000_000 ? 1 : 0)} MB`;
}

/**
 * What a settled one's answer says, as a chip: approved (the integration sends it; `Logged` beside it once its outward
 * action is kept), not sent, or answered in words.
 */
export function draftDone(part: unknown): { word: string; no: boolean } {
  const v = s(o(o(o(part).answer).value).kind);
  if (v === "yes" || v === "always") return { word: "Approved", no: false };
  if (v === "text") return { word: "Answered in words", no: true };
  return { word: "Not sent", no: true };
}

/** The revision an answer was taken at (`Answer.rev`, at its top level); none for a refusal or one without. */
export function answeredRev(a: unknown): number | undefined {
  const r = o(a);
  const rev = r.ok === true ? Number(r.rev) : NaN;
  return Number.isFinite(rev) && rev > 0 ? rev : undefined;
}

/** The attachments an edit was made over, as one key: the hub's places and what each is. */
export const attachmentsKey = (d: Pick<OutwardDraft, "attachments" | "attachmentCount">): string =>
  `${d.attachmentCount}|${d.attachments.map((a) => `${a.index}:${a.name}:${a.deliverable}:${a.attachment}`).join("|")}`;

/** Said when the draft's attachments moved under an edit (another device's edit): nothing is removed by a stale place. */
export const DRAFT_CHANGED = "Draft changed";

/**
 * Whether an edit can still go over the draft as it is now: its attachment removals name places in the list the edit
 * began on, so a list that moved since refuses them (`DRAFT_CHANGED`) rather than removing whatever sits there now.
 */
export const baseHolds = (base: { attachments: string } | null, d: Pick<OutwardDraft, "attachments" | "attachmentCount">, e: Pick<DraftEdit, "removed">): boolean =>
  !base || !e.removed.length || base.attachments === attachmentsKey(d);

/** Whether two sets of removed places are the same, in any order. */
const sameRemoved = (a: readonly number[], b: readonly number[]): boolean => {
  const x = [...new Set(a)].sort((m, n) => m - n);
  const y = [...new Set(b)].sort((m, n) => m - n);
  return x.length === y.length && x.every((v, i) => v === y[i]);
};

/** Whether two edits say the same thing (by value, not by being the same object). */
export const sameEdit = (a: DraftEdit, b: DraftEdit): boolean =>
  same(a.to, b.to) && same(a.cc, b.cc) && a.subject.trim() === b.subject.trim() && a.body.trim() === b.body.trim() && sameRemoved(a.removed, b.removed);

/**
 * What Save (or Send's save first) does with `edit`:
 * - `skip`: the same edit is saved already and the part has not caught up: nothing is sent again (a second `ask.edit`
 *   over the part as drawn before would remove a shifted attachment, or be refused), and the answer goes with the
 *   revision that save was taken at;
 * - `none`: it changes nothing: the answer goes with the revision drawn now;
 * - `refuse`: its removals name places in a list that moved since the edit began (`DRAFT_CHANGED`);
 * - `send`: the patch, with the revision the edit began at.
 */
export type SaveStep = { kind: "skip"; rev: { expect_rev?: number } } | { kind: "none" } | { kind: "refuse"; why: string } | { kind: "send"; patch: Record<string, unknown>; rev?: number };

export function saveStep(i: {
  draft: Pick<OutwardDraft, "to" | "cc" | "subject" | "body" | "attachments" | "attachmentCount">;
  edit: DraftEdit;
  saved: { edit: DraftEdit; rev?: number } | null;
  base: { rev?: number; attachments: string } | null;
}): SaveStep {
  if (i.saved && sameEdit(i.edit, i.saved.edit)) return { kind: "skip", rev: i.saved.rev !== undefined ? { expect_rev: i.saved.rev } : {} };
  // Before the patch: a list that moved so far that a removed place no longer exists would drop that removal from the
  // patch, and the draft would go with the attachment the member took off.
  if (!baseHolds(i.base, i.draft, i.edit)) return { kind: "refuse", why: DRAFT_CHANGED };
  const patch = draftPatch(i.draft, i.edit);
  if (!patch) return { kind: "none" };
  return { kind: "send", patch, rev: i.base?.rev };
}

/** An edit with what is still typed in To and Cc taken in (Send and Save never leave a typed address behind). */
export const withTyped = (e: DraftEdit, typed: { to: string; cc: string }): DraftEdit => ({
  ...e,
  to: typed.to.trim() ? addRecipients(e.to, typed.to) : e.to,
  cc: typed.cc.trim() ? addRecipients(e.cc, typed.cc) : e.cc,
});
