// What an ask that pins a revision says and offers (DELIVERABLES_UNIFIED_SPEC 11.4), and what a notice that delivers
// one does (11.5), as data: tested with no page.
//
// An ask is iteration: its answers say what they carry, and while the file has changed under the pin, the first answer
// is the next step itself (Compare, then Approve that revision): never a greyed Approve. A notice is delivery: nothing
// in it approves or rejects. Its two actions are Dismiss and Start thread, and a change since is a cue, not a gate.

import { pinFreshness, sameActor, type Actor, type DeliverablePinRecord, type DeliverableRevisionRecord } from "../deliverables/types";
import type { DeliverableSaveCheck } from "../deliverables/DeliverableSurface";
import { sendNotesLabel } from "./askReviewNotes";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/asks";

export type PinAnswer = { label: string; does: "approve" | "compare" | "request" };

export interface AskPinModel {
  state: "fresh" | "edited" | "stale";
  /** The one line over the file; "" when there is nothing to say. */
  cue: string;
  /** In the name's weight: someone else moved the file. */
  loud: boolean;
  primary: PinAnswer;
  secondary: PinAnswer;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The ask's pin, its cue and its two answers (11.4):
 *   - fresh: Approve, Request changes;
 *   - the member edited it here: "Includes your edits", Approve with my edits (N), Request changes;
 *   - someone else moved the file: "The file changed since this was pinned", Compare rev X with rev Y, then (once
 *     Compare was opened) Approve rev Y; Request changes.
 * Once the member has notes waiting (on the files, or anywhere else on the ask), sending them is the main thing: Send
 * notes (N) first, and the step forward (Approve, Approve with my edits, Compare, Approve rev Y) second, never greyed.
 */
export function askPinModel(i: {
  pin: Pick<DeliverablePinRecord, "is_stale" | "moved_by" | "pinned_state">;
  me: Actor | null | undefined;
  pinnedSeq?: number;
  headSeq?: number;
  /** Edits the member made here, not yet in a revision the ask knows (`Approve with my edits (N)`). */
  edits?: number;
  /** Notes the member wrote that wait: on the pinned files, and any other the ask's answer carries (`Send notes (N)`). */
  notes?: number;
  /** Compare was opened from this ask. */
  compared?: boolean;
}): AskPinModel {
  const f = pinFreshness(i.pin, i.me);
  const notes = i.notes ?? 0;
  const edits = i.edits ?? 0;
  const answers = (proceed: PinAnswer): Pick<AskPinModel, "primary" | "secondary"> =>
    notes > 0 ? { primary: { label: sendNotesLabel(notes), does: "request" }, secondary: proceed } : { primary: proceed, secondary: { label: t("asks.requestChanges"), does: "request" } };
  if (f.stale && !f.movedByMe) {
    const from = i.pinnedSeq !== undefined ? t("asks.pin.rev", { n: String(i.pinnedSeq) }) : t("asks.pin.pinnedRev");
    const to = i.headSeq !== undefined ? t("asks.pin.rev", { n: String(i.headSeq) }) : t("asks.pin.latest");
    return {
      state: "stale",
      cue: t("asks.pin.cue"),
      loud: true,
      ...answers(i.compared ? { label: t("asks.pin.approve", { rev: to }), does: "approve" } : { label: t("asks.pin.compare", { from, to }), does: "compare" }),
    };
  }
  if (f.movedByMe || edits > 0) {
    const n = Math.max(edits, f.movedByMe ? 1 : 0);
    return { state: "edited", cue: t("asks.pin.includes"), loud: false, ...answers({ label: t("asks.pin.approveEdits", { n }), does: "approve" }) };
  }
  return { state: "fresh", cue: "", loud: false, ...answers({ label: t("asks.w.approve"), does: "approve" }) };
}

/** What `livePinOf` reads of a file the surface has read: its head and the revisions it listed. */
export interface PinLoaded {
  head: Pick<DeliverableRevisionRecord, "id" | "seq" | "actor"> | null;
  revisions: readonly Pick<DeliverableRevisionRecord, "id" | "seq" | "actor" | "state">[];
}

type PinFacts = Pick<DeliverablePinRecord, "revision" | "is_stale" | "moved_by" | "pinned_state" | "head_revision">;

/** A revision id the hub minted: a ULID, so a later one sorts after an earlier one. */
const ULID_REV = /^rev_[0-9A-HJKMNP-TV-Z]{26}$/;

/**
 * Whether `head` replaced `judged` in its slot: the hub squashed a held autosave into a newer one at the same number, so
 * the head the hub judged against is gone (`judgedRow` not listed) or listed at the head's number, and `head` was
 * minted after it. Only real ids say so; any other is never taken for newer.
 */
function squashedInto(judged: string, judgedRow: { seq: number } | undefined, head: { id: string; seq: number }): boolean {
  if (judgedRow && judgedRow.seq !== head.seq) return false;
  return ULID_REV.test(judged) && ULID_REV.test(head.id) && head.id > judged;
}

/**
 * The pin as the file now is, not as the hub last said: once the surface has read a head that is not the
 * one the hub judged the pin against (`head_revision`, the head when it was read: the member saved an edit here,
 * someone else moved it), the pin is stale, moved by that head's author, at that head, at once and with no read again.
 * While the head is the one the hub judged against, the pin is as the hub said: a proposal is never the head, and it
 * is fresh until the head moves past it (`proto` `a_pinned_proposal_goes_stale_only_when_the_head_moves_past_it`).
 * `edits` counts the member's own revisions committed after the pinned one, for `Approve with my edits (N)`, whether
 * the hub or the surface said it moved; with the pinned revision not among those listed, only a head of theirs counts.
 */
export function livePinOf<P extends PinFacts>(pin: P, loaded: PinLoaded | null | undefined, me: Actor | null | undefined): { pin: P; edits: number } {
  const head = loaded?.head;
  if (!loaded || !head || !pin.revision) return { pin, edits: 0 };
  const mine = (a: Actor) => !!me && sameActor(a, me);
  const pinned = loaded.revisions.find((r) => r.id === pin.revision);
  /** The member's own revisions committed after the pinned one, up to the head. */
  const edits = pinned
    ? loaded.revisions.filter((r) => r.state === "committed" && r.seq > pinned.seq && r.seq <= head.seq && mine(r.actor)).length
    : mine(head.actor)
      ? 1
      : 0;
  if (head.id === (pin.head_revision ?? pin.revision)) return { pin, edits: pin.is_stale ? edits : 0 };
  // The hub already judged the pin against a head newer than the one read here (another tab saved rev 4 while this one
  // still holds rev 3): the hub's word stands, never laid back to the older head read here.
  const pinHead = pin.head_revision ? loaded.revisions.find((r) => r.id === pin.head_revision) : undefined;
  // Unless the head read here replaced the hub's in its slot (a squashed autosave): then the head here is the newer.
  if (pin.head_revision && pin.head_revision !== head.id && (!pinHead || pinHead.seq >= head.seq) && !squashedInto(pin.head_revision, pinHead, head)) {
    return { pin, edits: pin.is_stale ? Math.max(edits, pin.moved_by && mine(pin.moved_by) ? 1 : 0) : 0 };
  }
  const live: P = { ...pin, is_stale: true, head_revision: head.id, moved_by: head.actor, pinned_state: pin.pinned_state ?? pinned?.state ?? "committed" };
  // A head the member wrote is at least one edit of theirs, even when the list read holds no more than the head.
  return { pin: live, edits: mine(head.actor) ? Math.max(1, edits) : edits };
}

/**
 * Before a yes goes: the pins read again from the hub, each at the head this tab showed when it was pressed?
 * Another tab may have moved a file (the member's own save, someone else's) while this one still showed the older
 * head and its Approve. `null`: the yes may go. Else the file to look at again, and whether Compare is the step (the
 * file changed under the pin by someone else, not yet compared at its head) or the answers, now redrawn, are.
 */
export function approvalCheck(i: {
  /** Each pinned file's head as this tab showed it, by deliverable. */
  shown: ReadonlyMap<string, string | null | undefined>;
  /** The pins as the hub says now, each with its head as it is here (`livePinOf`). */
  fresh: readonly { deliverable: string; head: string | null | undefined }[];
  /** The answers' lead, from the pins read again. */
  lead: { deliverable: string; model: AskPinModel } | null;
}): { deliverable: string; compare: boolean } | null {
  const moved = i.fresh.find((p) => !i.shown.has(p.deliverable) || (i.shown.get(p.deliverable) ?? null) !== (p.head ?? null));
  const m = i.lead?.model;
  const uncompared = !!m && m.state === "stale" && (m.primary.does === "compare" || m.secondary.does === "compare");
  if (uncompared) return { deliverable: i.lead!.deliverable, compare: true };
  return moved ? { deliverable: moved.deliverable, compare: false } : null;
}

/** What an answer carries, given what each pinned file holds here (pure, for the tests). */
export function carryPlan(i: {
  verdict: "yes" | "no" | null;
  lead: { model: AskPinModel; head?: string | null } | null;
  draftIds: readonly string[];
}): { edited_revision?: string; attached_note_ids: string[] } | null {
  // The revision approved: the member's own edit (it moved the head), or the newer one they compared and approve,
  // first or stepped down behind Send notes.
  const m = i.lead?.model;
  const approves = i.verdict === "yes" && !!m && (m.state === "edited" || (m.state === "stale" && (m.primary.does === "approve" || m.secondary.does === "approve")));
  const edited = approves && i.lead?.head ? i.lead.head : undefined;
  if (!edited && !i.draftIds.length) return null;
  return { ...(edited ? { edited_revision: edited } : {}), attached_note_ids: [...i.draftIds] };
}

/** What one pinned file adds to an answer: the member's drafts, whether edits wait to be returned, its head. */
export interface PinCarry {
  draftIds: readonly string[];
  edits: boolean;
}

/**
 * What a pinned file says it holds: as its view told it on load, or as read from the hub (`readStartFacts`). Never its
 * head: the revision an answer approves is the pin's as shown and checked (`confirmYes`), not a later read's.
 */
export interface PinHolds {
  draftIds: readonly string[];
  edits: unknown;
}

/**
 * What each pinned file adds to an answer, by deliverable: as its view told it on load, else read from the hub for
 * each file not loaded yet, all at once. An answer pressed before a file's bytes minted, or with its machine away, so
 * still carries the member's drafts and held edits. A file whose read fails adds nothing, and the answer goes on.
 */
export async function pinCarries(
  ids: readonly string[],
  loadedOf: (id: string) => PinHolds | undefined,
  read: (id: string) => Promise<PinHolds | null>,
): Promise<Map<string, PinCarry>> {
  const facts = await Promise.all(ids.map(async (id) => [id, loadedOf(id) ?? (await read(id).catch(() => null))] as const));
  const out = new Map<string, PinCarry>();
  for (const [id, f] of facts) if (f) out.set(id, { draftIds: [...f.draftIds], edits: !!f.edits });
  return out;
}

/**
 * Why a pinned file's save is not done, of the files an answer carries (each surface's `saveCheck`, read at once): the
 * first file's words that is unsaved, in conflict or still saving; null when every one is saved (or none is mounted).
 * An answer asks for the held edits back (`return_edits`) only when null, as Notice Focus's Start thread does.
 */
export function pinsUnsaved(checks: Iterable<(() => string | null) | null | undefined>): string | null {
  for (const check of checks) {
    const why = check?.() ?? null;
    if (why) return why;
  }
  return null;
}

/**
 * The most `settlePins` waits when its caller names no bound: the surface's own (`SETTLE_SAVES_MS` in
 * `DeliverableSurface`), said again here so this module stays one that runs with no page.
 */
export const SETTLE_PINS_MS = 8_000;

/** What a file still saving once the wait is over says, when its own read says nothing. */
const STILL_SAVING = (): string => t("asks.pin.saving");

/**
 * Lets every pinned file's save land before an answer goes, all at once: each file's `settle` where its surface offers
 * one (staged edits saved, a save under way waited for), else its state read as it is. The first file's words that is
 * still unsaved, in conflict or saving (a settle that throws says why); null when every one is saved (or none is
 * mounted). Never longer than `timeoutMs`, whatever a settle waits on: a file not settled by then answers as it reads
 * now, and "still saving" when that says nothing, so its held edits stay back.
 */
export async function settlePins(checks: Iterable<DeliverableSaveCheck | null | undefined>, timeoutMs = SETTLE_PINS_MS): Promise<string | null> {
  const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e)) || t("asks.pin.notSaved");
  const LATE = Symbol("late");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<typeof LATE>((done) => (timer = setTimeout(() => done(LATE), Math.max(0, timeoutMs))));
  try {
    const said = await Promise.all(
      [...checks].map(async (check) => {
        if (!check) return null;
        const settled = (async () => {
          try {
            return (await (check.settle ? check.settle() : check())) ?? null;
          } catch (e) {
            return wordsOf(e);
          }
        })();
        const got = await Promise.race([settled, late]);
        if (got !== LATE) return got;
        try {
          return check() ?? STILL_SAVING();
        } catch (e) {
          return wordsOf(e);
        }
      }),
    );
    return said.find((why) => !!why) ?? null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The member's own drafts on each pinned file not loaded yet, read from the hub all at once: Send notes (N)
 * counts them before the file's view tells its own, as the answer already carries them (`pinCarries`). A file
 * loaded is never read (its view's drafts are the ones). A file whose read fails or says nothing is left out.
 */
export async function pinDraftIds(
  ids: readonly string[],
  loadedOf: (id: string) => unknown,
  read: (id: string) => Promise<readonly string[] | null>,
): Promise<Map<string, readonly string[]>> {
  const found = await Promise.all(
    ids.filter((id) => loadedOf(id) === undefined).map(async (id) => [id, await Promise.resolve().then(() => read(id)).catch(() => null)] as const),
  );
  const out = new Map<string, readonly string[]>();
  for (const [id, drafts] of found) if (Array.isArray(drafts)) out.set(id, drafts);
  return out;
}

export interface NoticePinModel {
  /** The cue over the file, only once it moved on since it was delivered: never a gate. */
  cue: string;
  /** "Compare rev 6 with rev 7", beside the cue. */
  compare: string;
  /** The foot's two actions, Dismiss first (primary), and only these: a notice asks nothing. */
  actions: readonly [string, string];
  /** The card's word in the Inbox's list: `Rev 6, delivered`. */
  cardWord: string;
}

/** A notice that delivers a file (11.5; section 18, gap 5). */
export function noticePinModel(i: { pin: Pick<DeliverablePinRecord, "is_stale" | "moved_by" | "pinned_state">; pinnedSeq?: number; headSeq?: number; drafts?: number; fromThread?: boolean }): NoticePinModel {
  const f = pinFreshness(i.pin, null, { delivered: true });
  const n = i.drafts ?? 0;
  // From a thread, what waits is sent there by the file's tray: Start new thread is only the way to another one.
  const start = i.fromThread ? t("asks.not.newThread") : n > 0 ? (n === 1 ? t("asks.pin.startNote") : t("asks.pin.startNotes", { n })) : t("asks.not.startThread");
  const compare = f.stale && i.pinnedSeq !== undefined && i.headSeq !== undefined ? t("asks.pin.compareRevs", { from: String(i.pinnedSeq), to: String(i.headSeq) }) : f.stale ? t("asks.pin.compareLatest") : "";
  return { cue: f.words, compare, actions: [t("asks.w.dismiss"), start], cardWord: i.pinnedSeq !== undefined ? t("asks.pin.revDelivered", { n: String(i.pinnedSeq) }) : t("asks.not.delivered") };
}

// ------------------------------------------------------------------------------------------- pins while read

/**
 * How many files an ask or a notice pins, as its synced row says (`pinned_deliverables_count`, always written by a hub
 * that keeps it, zero too): that count, 0 a known none; undefined when the row has no count at all (a row an older hub
 * wrote): not known until the pins are read.
 */
export function pinsExpected(count: unknown): number | undefined {
  if (count === undefined || count === null || count === "") return undefined;
  const n = Number(count);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
}

/** Whether a notice's row says it pins files (`pinsExpected`), before they are read: false when it says none, or nothing. */
export const pinsComing = (row: { pinned_deliverables_count?: unknown } | null | undefined): boolean => (pinsExpected(row?.pinned_deliverables_count) ?? 0) > 0;

/**
 * What an Inbox row reads a notice's pins again by: the row's own word of them (`pins_rev` and how many), so a pin made
 * on a notice already listed shows at once and nothing else on the row reads them; with no count (an older hub's row),
 * the row's revision, as an ask's does (`AskPin`).
 */
export function noticePinsKey(row: { pinned_deliverables_count?: unknown; pins_rev?: unknown; rev?: unknown }): string {
  const count = pinsExpected(row.pinned_deliverables_count);
  return count === undefined ? `row|${row.rev ?? ""}` : `${row.pins_rev ?? 0}|${count}`;
}

/** A read of the pins not answered in this long, with nothing to say how many are coming: their place is drawn. */
export const PINS_SLOW_MS = 200;

/** What the pins' block shows: the files, their place while they are read, the read failed, or nothing. */
export type PinsShown = "files" | "loading" | "error" | "none";

/**
 * What the pins' block shows (`AskPin`, Notice Focus):
 *   - files once read: kept while they are read again (a new pin, the line back) and when that read fails;
 *   - a known count over 0 and none read yet: their place at once while the read runs;
 *   - not known (an older hub): their place only once the read outlasts `PINS_SLOW_MS` (or at once after Try again),
 *     so a fast read with nothing pinned never flickers;
 *   - a known 0: nothing, whatever the read does (it still runs, for a row pinned before its hub kept the count);
 *   - a failed read, unless known 0: the error, with Try again.
 */
export function pinsShown(i: { files: boolean; reading: boolean; failed: boolean; slow: boolean; expected: number | undefined }): PinsShown {
  if (i.files) return "files";
  if (i.expected === 0) return "none";
  if (i.failed) return "error";
  if (i.reading && (i.expected !== undefined || i.slow)) return "loading";
  return "none";
}

/**
 * Whether the ask's own answer bar stands aside for the pin's: files shown, or known to come (read, or failed and to be
 * tried again), so a yes is never given without the files in view.
 */
export function pinsHoldAnswers(shown: PinsShown, expected: number | undefined): boolean {
  return shown === "files" || ((shown === "loading" || shown === "error") && (expected ?? 0) > 0);
}

/** The words of the block's place and of its failed read: an ask's pinned files, or a notice's delivered file. */
export interface PinsWords {
  loading: string;
  failed: string;
}

/** An ask's: how many when known (`Loading 3 pinned files`), one file or several. */
export function askPinsWords(expected: number | undefined): PinsWords {
  if (expected === 1) return { loading: t("asks.pin.loading1"), failed: t("asks.pin.gone1") };
  return { loading: expected !== undefined && expected > 1 ? t("asks.pin.loadingN", { n: expected }) : t("asks.pin.loading"), failed: t("asks.pin.gone") };
}

/** Notice Focus's: the one file it delivers, in its own word (Delivered). */
export const NOTICE_PIN_WORDS: PinsWords = { get loading() { return t("asks.pin.loadingD1"); }, get failed() { return t("asks.pin.goneD1"); } };

/** Notice Focus's for the count its row says: several known, their number (as `askPinsWords`); else the one file's. */
export function noticePinsWords(expected: number | undefined): PinsWords {
  if (expected === undefined || expected <= 1) return NOTICE_PIN_WORDS;
  return { loading: t("asks.pin.loadingDN", { n: expected }), failed: t("asks.pin.goneD") };
}

/** The same pin as read before, to the last field the block draws: kept as it was, so nothing is drawn again. */
export function samePin(a: DeliverablePinRecord, b: DeliverablePinRecord): boolean {
  return (
    a.deliverable === b.deliverable &&
    a.name === b.name &&
    a.revision === b.revision &&
    a.is_stale === b.is_stale &&
    a.head_revision === b.head_revision &&
    a.compare_from === b.compare_from &&
    a.pinned_state === b.pinned_state &&
    a.title === b.title &&
    a.summary === b.summary
  );
}
