// Unsent drafts carried between the member's own devices (`synced_drafts`, C13). `drafts.ts` keeps each on this device
// as it is typed and stays the one the screens read; this tells the hub of what changed here a moment later
// (`composer_draft.put`, `.clear`, `.transfer`), and takes in what the member's other devices wrote.
//
// What is kept beside each draft (`Agreed`) is the version this device and the hub last had alike: its revision, its
// clock and a fingerprint of the words. So a draft changed here is told from one that was not by its words alone, over a
// reload, an older copy of the store put back (WebKit) or a spell with no line. One not changed here follows the hub,
// whatever it says; one changed here is weighed against the hub's by when each was written, the later standing. Nothing
// is ever said of a draft this device holds as the hub does, nor of one neither has.
//
// It knows no engine: `composerSync.ts` gives it the hub (`DraftPort`). With none, or on a hub that does not offer it,
// nothing is sent and nothing is kept.

import { SYNC_NAMES, draftKeys, draftTime, draftsPutRight, flushDrafts, hasDraft, keptDraft, onDraftKept, onDraftMoved, onDraftsWiped, putDraft, signedOutAt, threwAway } from "./drafts";
import type { KeptDraft } from "./drafts";
import { fingerprint } from "./draftJournal";
import { isTypedId } from "./ids";

/** How long a change waits for the next, as the member types. */
export const PUSH_MS = 500;
/** What another device wrote waits until the member has typed nothing for this long. */
export const TYPING_MS = 1_500;
/** Past the furthest ahead the hub takes a screen's clock for (`DRAFT_SKEW_MOST`, 5 min): what is typed after a draft was
 *  let go by a clock ahead of this one is dated so, and the hub brings it back to its own. */
export const PAST_CLEARED_MS = 305_000;
/** A draft gone from the copy was let go a little after its last word, by a clock the copy does not say: the next draft
 *  here is dated this far past that word, or a screen dating its own ahead would have it let go too. */
const PAST_GONE_MS = 100;
/** How long the words typed on a composer the hub had let go of meanwhile wait to be said once more: past the millisecond
 *  it was let go in, by the hub's clock. */
const AGAIN_MS = 20;
/** How long the hub has to let a sent message's draft go itself, before it is told to. */
const SENT_MS = 3_000;
/** How long a draft let go is remembered, and the most of them. */
const GONE_MS = 30 * 24 * 60 * 60_000;
const GONE_MOST = 300;

// What the hub keeps of one draft at most (`pill/crates/proto/src/composer.rs`), in UTF-8 bytes; past it, a draft stays
// on this device alone. A little of the whole is left for what the hub adds to the row.
const WORDS_MOST = 65_536;
const CHIPS_MOST = 32;
const PASTES_MOST = 262_144;
const ROW_MOST = 384 * 1024 - 1024;

/** A `composer_draft` row, as the hub sends it. */
export interface DraftRow {
  rev: number;
  client_updated_at: number;
  origin_device?: string | null;
  [field: string]: unknown;
}
export type DraftAnswer = { ok: true; rev: number; output?: { kind?: unknown; reason?: unknown } | null } | { ok: false; reason?: string; rejected?: { why?: unknown } };

/** The hub's reasons that stand for as long as what was sent is the same. Any other (it is busy, no answer at all) may pass,
 *  and what it was said of is sent again once the copy has caught up again. As many drafts as it keeps of a member
 *  (`DRAFTS_PER_MEMBER_MOST`) is `invalid`, as every limit on what the record keeps: that one stays on this device, and
 *  is tried again as it is typed in, or as the app is loaded again. */
const STANDS = new Set<unknown>(["invalid", "conflict", "not_found", "exists", "not_allowed", "role_may_not", "members_only", "hub_only", "not_yet", "too_large", "unencodable"]);

export interface DraftPort {
  /** Whether the hub offers drafts on it. */
  on(): boolean;
  /** Whether the line is open and this device's copy caught up. */
  ready(): boolean;
  /** Whose drafts these are: the hub and the member, in one word; null while not known. */
  whose(): string | null;
  /** The hub's draft under a target: null for none, undefined while the copy has not said. */
  row(target: string): DraftRow | null | undefined;
  /** Every target the hub holds a draft under. */
  targets(): string[];
  /** The revision this device's copy of them is known to have come to: what the hub took after it, the copy may lack. */
  rev(): number;
  send(name: string, args: Record<string, unknown>): Promise<DraftAnswer>;
}

/** The version both had last: `print` of what it held, empty once let go. */
interface Agreed {
  at: number;
  rev: number;
  print: string;
}

interface State {
  /** The latest clock known of this draft, the hub's own word on it before this screen's (`lastKnownDraftAt`). */
  known: number;
  /** The highest revision the hub answered this screen, or another tab of this browser's, with, and the highest seen in the
   *  copy, both since the line last opened (`draftsLineOpened`): behind, the copy has yet to say what became of it. */
  acked: number;
  seen: number;
  /** Commands not answered yet. */
  out: number;
  /** What the last `put` not answered yet holds. */
  sent: string | null;
  /** What the last `put` the hub took held. */
  took: string | null;
  /** Changed on this page since it was last told of. */
  mine: boolean;
  /** To be told of as soon as it can be: its wait ended, or the copy caught up. */
  due: boolean;
  /** What the hub would not take: not said again until it changes, or where the reason may pass (`passing`), until the
   *  copy has caught up again. */
  refused: string | null;
  passing: boolean;
  /** The clock the hub took for no later than when it let this draft go (`cleared`); 0 for none. */
  past: number;
  /** That clock, from before the copy last caught up: it says nothing of the words there were then, and counts again for
   *  what is typed next. */
  pastBefore: number;
  /** Changed on this page since the copy last caught up: what the hub let go of before then was let go before these words. */
  since: boolean;
  /** Not looked at yet since the copy last caught up: its row may come a moment after. */
  caught: boolean;
  /** Begun on this page since the copy last caught up, on a composer the copy showed no draft of: a draft let go elsewhere
   *  was another. */
  fresh: boolean;
  /** The hub's clock for the last version seen in the copy, until it is gone from it. */
  shown: number;
  /** When the member last changed it here. */
  typed: number;
  /** Until when a message sent from it is left to let it go; 0 for none sent since the hub last had what is here. */
  sentUntil: number;
  /** That message: the clock it says of the draft, how many times it is on its way to the hub, the revision the hub took
   *  it at since the line last opened (0: not yet), and the one it took it at before then (`was`): a row past that is of
   *  after it, another draft, unless the hub is back at an older copy, where a row before it says nothing. */
  message: { at: number; out: number; rev: number; was: number };
  /** Being moved: neither end is looked at. */
  moving: boolean;
  /** The revision another tab of this device wrote, and when it was first seen. */
  beside: { rev: number; since: number } | null;
  timer: ReturnType<typeof setTimeout> | null;
  again: ReturnType<typeof setTimeout> | null;
}

let port: DraftPort | null = null;
/** This device signed out: nothing more is sent or taken in by this page. */
let over = false;
/** `drafts.ts` looked its store through (`draftsPutRight`). */
let looked = false;
const states = new Map<string, State>();

const word = () => Math.random().toString(36).slice(2, 12);
const tab = word();

/** The composers a hub keeps drafts of: a thread's, and a new thread's at Home or in a project (`DraftTarget`). */
export const isDraftTarget = (key: string): boolean => key === "new:home" || (key.startsWith("new:") ? isTypedId("prj", key.slice(4)) : isTypedId("thr", key));

function stateOf(key: string): State {
  let s = states.get(key);
  if (!s) {
    s = { known: agreedOf(key)?.at ?? 0, acked: 0, seen: 0, out: 0, sent: null, took: null, mine: false, due: false, refused: null, passing: false, past: 0, pastBefore: 0, since: false, caught: false, fresh: false, shown: 0, typed: 0, sentUntil: 0, message: { at: 0, out: 0, rev: 0, was: 0 }, moving: false, beside: null, timer: null, again: null };
    states.set(key, s);
  }
  return s;
}

// ------------------------------------------------------------ what is kept on the device

const OF = `${SYNC_NAMES}-of`;
const nameOf = (key: string) => `${SYNC_NAMES}:${key}`;
/** What the store had no room for. */
const unkept = new Map<string, string>();

function readKept(name: string): Record<string, unknown> | null {
  try {
    const got = JSON.parse(unkept.get(name) ?? localStorage.getItem(name) ?? "null") as unknown;
    return got && typeof got === "object" ? (got as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function writeKept(name: string, value: object | null): void {
  unkept.delete(name);
  try {
    if (value) localStorage.setItem(name, JSON.stringify(value));
    else localStorage.removeItem(name);
  } catch {
    if (value) unkept.set(name, JSON.stringify(value));
  }
}

const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

function agreedOf(key: string): Agreed | null {
  const got = readKept(nameOf(key));
  return got && typeof got.print === "string" ? { at: count(got.at), rev: count(got.rev), print: got.print } : null;
}

/** The revision in what another tab kept before (`agreedOf`); 0 for none. */
function revIn(raw: string | null): number {
  try {
    return count((JSON.parse(raw ?? "null") as { rev?: unknown } | null)?.rev);
  } catch {
    return 0;
  }
}

function agreedKeys(): string[] {
  const names = new Set(unkept.keys());
  try {
    for (let i = 0; i < localStorage.length; i++) names.add(localStorage.key(i) ?? "");
  } catch {
    // A store the page may not read holds none.
  }
  const prefix = nameOf("");
  return [...names].filter((n) => n.startsWith(prefix)).map((n) => n.slice(prefix.length));
}

/** This browser, as `origin_device` begins with it, and since when it has kept drafts with this hub for this member. */
let own = { device: "", since: 0 };

/** Starts afresh with another hub, or another member, or since this device signed out (an older copy of the store put back):
 *  what was alike then says nothing of now. */
function begin(whose: string): void {
  const got = readKept(OF);
  if (got && got.of === whose && typeof got.device === "string" && count(got.since) > signedOutAt()) {
    if (own.device && own.device !== got.device) states.clear();
    own = { device: got.device, since: count(got.since) };
    return;
  }
  states.clear();
  for (const key of agreedKeys()) writeKept(nameOf(key), null);
  own = { device: word(), since: Math.max(Date.now(), signedOutAt() + 1) };
  writeKept(OF, { of: whose, ...own });
}

const origin = () => `${own.device}.${tab}`;
const fromHere = (row: DraftRow) => !!own.device && String(row.origin_device ?? "").startsWith(`${own.device}.`);

// ------------------------------------------------------------ a draft, as it goes

type Fields = Record<string, unknown>;
const text = (v: unknown) => (typeof v === "string" ? v : "");
const objects = (v: unknown): Fields[] => (Array.isArray(v) ? v.filter((x): x is Fields => !!x && typeof x === "object") : []);

/** What the hub is told a draft holds (`ComposerDraftPut`); null for nothing a member would miss. A paste no chip in the
 *  words names is no part of it (`hasDraft`). */
function wireOf(d: KeptDraft): Fields | null {
  const cites = objects(d.cites).map((c) => ({ id: text(c.id), excerpt: text(c.excerpt), comment: text(c.comment) }));
  const notes = objects(d.notes).map(({ id, title, anchor, text: said, voice }) => ({
    id: text(id),
    note: { anchor, text: text(said), ...(voice === true ? { voice: true } : {}) },
    ...(typeof title === "string" ? { title } : {}),
  }));
  const refs = objects(d.refs).map((r) => ({ kind: text(r.kind), id: text(r.id), title: text(r.title) }));
  const pastes = objects(d.pastes)
    .filter((p) => d.words.includes(`[[pill:paste:${text(p.id)}]]`))
    .map((p) => ({ id: text(p.id), text: text(p.text), at: Math.trunc(count(p.at)) }));
  const worded = !!d.words.trim();
  if (!worded && !cites.length && !notes.length && !refs.length) return null;
  return {
    words: worded ? d.words : "",
    ...(d.dictated && worded ? { dictated: true } : {}),
    ...(cites.length ? { cites } : {}),
    ...(notes.length ? { notes } : {}),
    ...(refs.length ? { refs } : {}),
    ...(pastes.length ? { pastes } : {}),
  };
}

/** The draft a row holds, as this device keeps one. */
function draftIn(row: DraftRow): KeptDraft {
  return {
    words: text(row.words),
    dictated: row.dictated === true,
    cites: objects(row.cites),
    notes: objects(row.notes).map(({ id, note, title }) => ({ id, ...(note as Fields), ...(typeof title === "string" ? { title } : {}) })),
    refs: objects(row.refs),
    pastes: objects(row.pastes),
  };
}

const inOrder = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(inOrder) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, inOrder(x)])) : v;
const printOf = (wire: Fields | null): string => (wire ? fingerprint(JSON.stringify(inOrder(wire))) : "");

const bytes = (s: string) => new TextEncoder().encode(s).length;

/** Whether the hub has room for it (`ComposerDraftPut::check`). */
function fits(args: Fields): boolean {
  if (bytes(text(args.words)) > WORDS_MOST) return false;
  if (["cites", "notes", "refs", "pastes"].some((part) => objects(args[part]).length > CHIPS_MOST)) return false;
  if (objects(args.pastes).reduce((n, p) => n + bytes(text(p.text)), 0) > PASTES_MOST) return false;
  return bytes(JSON.stringify(args)) <= ROW_MOST;
}

// ------------------------------------------------------------ told, and taken in

const holds = new Set<(key: string) => boolean>();
/** `held` says whether the draft under a key is one the member is in the middle of (a word the keyboard still composes):
 *  what another device wrote waits. The returned call lets it go. */
export function holdDraftSync(held: (key: string) => boolean): () => void {
  holds.add(held);
  return () => void holds.delete(held);
}

const busy = (key: string, s: State) => Date.now() - s.typed < TYPING_MS || [...holds].some((held) => held(key));

function later(key: string, s: State, ms: number): void {
  if (s.again) clearTimeout(s.again);
  s.again = setTimeout(() => ((s.again = null), settle(key)), ms);
}

const live = () => !over && looked && !!port && port.on() && port.ready();

/** The drafts the copy is behind on: looked at again as it comes on (`draftsCameOn`). */
const awaited = new Set<string>();
/** Whether the copy has yet to come to what the hub last took of a draft from this browser: until then, that it holds none
 *  is no word of the hub's. */
const isBehind = (s: State, had: Agreed | null) => Math.max(s.acked, had?.rev ?? 0) > port!.rev();

/** Whether the hub is back at an older copy of its own (a backup put back), from before it took the version kept here as
 *  alike: just caught up, the copy has not come to that, and the hub has said nothing of it since the line opened; or it has
 *  come past it with an older one there, or, just caught up, with another at that very revision (other words, by another
 *  clock: the same words by another are this screen's own, their clock put right). Of a draft let go, that revision is only
 *  the last it was seen at: its row there is from before it went, in a copy yet to come to that. What was alike then says
 *  nothing of now. */
function wentBack(s: State, had: Agreed, row: DraftRow | null): boolean {
  if (had.rev > port!.rev()) return s.caught && had.rev > Math.max(s.acked, s.seen);
  if (!row || row.rev !== had.rev) return !!row && row.rev < had.rev;
  return s.caught && !!had.print && row.client_updated_at !== had.at && printOf(wireOf(draftIn(row))) !== had.print;
}

/** The time of what this device holds under `key`: when it was written, and never before the version it was written over. */
const clockOf = (key: string, s: State) => Math.max(draftTime(key), s.known + 1);

function agree(key: string, s: State, at: number, rev: number, print: string): void {
  s.known = at;
  s.refused = null;
  s.passing = false;
  s.past = s.pastBefore = s.sentUntil = 0;
  s.mine = s.due = false;
  writeKept(nameOf(key), { at, rev, print });
}

/** Makes this device's draft the hub's (`row`), or none. */
function take(key: string, s: State, row: DraftRow | null): void {
  if (busy(key, s)) return later(key, s, TYPING_MS / 3);
  if (s.timer) clearTimeout(s.timer);
  s.timer = null;
  putDraft(key, row ? draftIn(row) : null);
  // As this device reads it back: the hub may say the same draft in other words (a field left out, or filled in).
  if (row) agree(key, s, row.client_updated_at, row.rev, printOf(wireOf(keptDraft(key))));
  else agree(key, s, s.known, s.seen, "");
}

/**
 * Looks at one draft as this device and the hub have it now, and does what is left to do: takes in the hub's, tells it of
 * this device's, or nothing. Called as either changes; asks nothing of what was looked at before.
 */
function settle(key: string, urgent = false): void {
  if (!live() || !isDraftTarget(key)) return;
  const s = stateOf(key);
  if (s.moving) return;
  const row = port!.row(key);
  if (row === undefined) return;
  if (row) [s.seen, s.shown] = [Math.max(s.seen, row.rev), row.client_updated_at];
  else if (s.shown) [s.known, s.shown] = [Math.max(s.known, s.shown + PAST_GONE_MS), 0];
  // What was sent is answered first, and this looked at again then; a page on its way out does not wait.
  if (s.out && !urgent) return;

  const wire = wireOf(keptDraft(key));
  const print = printOf(wire);
  let had = agreedOf(key);
  const back = !!had && wentBack(s, had, row);
  s.caught = false;
  if (had && back) {
    // Weighed as words the hub never had, by when each was written. Let go since what the hub is back at, it goes again.
    s.known = Math.max(s.known, had.at);
    s.due = true;
    const later = !!row && had.at >= row.client_updated_at;
    had = null;
    writeKept(nameOf(key), null);
    if (later && !print && !s.out) return clear(key, s, clockOf(key, s));
  }
  const changed = print !== (had?.print ?? "");
  const behind = isBehind(s, had);

  if (row && had && row.rev === had.rev && row.client_updated_at !== had.at) {
    // This screen's own word come back: the hub's clock for it is the one that counts, and what it holds is here already.
    had.at = row.client_updated_at;
    writeKept(nameOf(key), had);
    if (!s.out) s.known = had.at;
  }
  if (had && !s.out && s.known < had.at) s.known = had.at;

  if (row && !s.out && row.rev >= s.acked && row.rev > (had?.rev ?? 0)) {
    // A version not seen yet.
    if (print && print === printOf(wireOf(draftIn(row)))) return agree(key, s, row.client_updated_at, row.rev, print);
    if (!had && !print) {
      // Thrown away here, later than it was written there, and the hub never told.
      const gone = draftTime(key);
      if (gone > row.client_updated_at && (gone >= own.since || threwAway(key, text(row.words)))) return clear(key, s, gone);
    }
    if (!print && s.sentUntil) {
      // Written before the message sent from here was taken, it goes with it, and would be back in the composer for a
      // moment: told only once the copy shows what the hub made of that message. What is there then is another draft.
      const { out, rev, was } = s.message;
      if (out) return;
      if (rev > port!.rev()) return void awaited.add(key);
      if (rev || (was && row.rev > was)) return take(key, s, row);
      const wait = s.sentUntil - Date.now();
      if (wait > 0) return later(key, s, wait);
    }
    if (fromHere(row)) {
      // Another tab's of this browser, or this one's before a reload: its words were written to the store both read, and
      // may not have come here yet.
      if (s.beside?.rev !== row.rev) s.beside = { rev: row.rev, since: Date.now() };
      const wait = s.beside.since + TYPING_MS - Date.now();
      if (!changed && wait > 0) return later(key, s, wait);
      if (!changed) return take(key, s, row);
      s.known = Math.max(s.known, row.client_updated_at);
    } else if (!changed || clockOf(key, s) < row.client_updated_at) return take(key, s, row);
    // Written later here: it is told of, over what the hub has.
    else s.known = Math.max(s.known, row.client_updated_at);
  }

  if (!row && !s.out && had?.print) {
    // Gone on the hub, or the copy has yet to show what the hub took from here.
    if (behind && !changed) return void awaited.add(key);
    if (!behind) {
      s.known = Math.max(s.known, had.at + PAST_GONE_MS);
      if (!print) return agree(key, s, s.known, Math.max(s.seen, s.acked), "");
      if (!changed) return take(key, s, null);
    }
  }

  if (!changed) return void (s.mine = s.due = false);
  if (!s.due && !urgent) return;
  if (print === s.refused || (s.out && print === s.sent)) return;
  if (!print) {
    // The message it was sent in lets it go: told by itself only where that one did not.
    if (s.sentUntil) {
      if (s.message.out) return;
      if (s.message.rev > port!.rev()) return void awaited.add(key);
      const wait = s.sentUntil - Date.now();
      if (wait > 0) return later(key, s, wait);
    }
    return clear(key, s, clockOf(key, s));
  }
  put(key, s, wire!, print, row ?? null);
}

function put(key: string, s: State, wire: Fields, print: string, row: DraftRow | null): void {
  // Typed since a clock ahead of this one let the draft go: past the furthest it can be ahead.
  const at = s.past && !row ? Math.max(Date.now(), s.known, s.past) + PAST_CLEARED_MS : clockOf(key, s);
  const args = { target: key, ...wire, client_updated_at: at, origin_device: origin() };
  s.due = false;
  if (!fits(args)) return void (s.refused = print);
  const before = s.known;
  s.known = at;
  s.mine = false;
  s.sentUntil = 0;
  s.sent = print;
  ask(key, s, "composer_draft.put", args, (a) => {
    const why = skipped(a);
    if (a.ok && !why) {
      s.took = print;
      s.acked = Math.max(s.acked, a.rev);
      // The hub's now: let go after this, it was these words that were.
      s.fresh = false;
    }
    // One sent after it says more.
    if (s.sent !== print || s.out) return;
    s.sent = null;
    if (a.ok && !why) {
      const more = { mine: s.mine, due: s.due };
      agree(key, s, at, a.rev, print);
      Object.assign(s, more);
      return;
    }
    // `stale`: another device wrote since, and what it wrote is on its way here. `cleared`: let go since. Either way these
    // words stay as they are on this device, and are not said again; what is typed next is.
    s.refused = print;
    s.passing = passes(a);
    if (s.known === at) s.known = before;
    if (why !== "cleared") return;
    letGoAt(s, at);
    if (!s.fresh) return;
    // But begun here after that draft was seen gone, by a clock behind the one that let it go: said once more, dated past it.
    s.fresh = false;
    s.refused = null;
    s.mine = true;
    s.timer ??= setTimeout(() => now(key), AGAIN_MS);
  });
}

/** The hub let the draft go by a clock no earlier than `at`: what is typed after is dated past that. Sent before the copy
 *  last caught up and answered after, it says so of what is typed next alone, never of the words there were then. */
function letGoAt(s: State, at: number): void {
  if (s.since) s.past = at;
  else s.pastBefore = Math.max(s.pastBefore, at);
}

function clear(key: string, s: State, at: number): void {
  s.due = s.mine = false;
  s.known = Math.max(s.known, at);
  ask(key, s, "composer_draft.clear", { target: key, client_updated_at: at }, (a) => {
    const why = skipped(a);
    if (!a.ok || why === "stale") return void ([s.refused, s.passing] = ["", passes(a)]);
    // None there as of then, whether it was this that let it go or not.
    s.acked = Math.max(s.acked, a.rev);
    // `no_draft`: let go already, by a clock no earlier than this one.
    const more = { mine: s.mine, due: s.due, ...(why ? { past: s.past, pastBefore: s.pastBefore } : {}) };
    agree(key, s, s.known, a.rev, "");
    Object.assign(s, more);
  });
}

const passes = (a: DraftAnswer): boolean => !a.ok && !STANDS.has(a.rejected?.why);
const skipped = (a: DraftAnswer): string => (a.ok && a.output?.kind === "skipped" ? text(a.output.reason) || "skipped" : "");

/** Sends, takes the answer in once it is the last one out, and looks at the draft again. */
function ask(key: string, s: State, name: string, args: Fields, then: (a: DraftAnswer) => void): void {
  s.out++;
  let answer: Promise<DraftAnswer>;
  // Sent now, in its place among what else this page sends.
  try {
    answer = port!.send(name, args);
  } catch {
    answer = Promise.resolve({ ok: false });
  }
  void answer
    .catch((): DraftAnswer => ({ ok: false }))
    .then((a) => {
      s.out--;
      if (over) return;
      then(a);
      settle(key);
    });
}

/** Whether the copy, caught up, shows no draft under `key`, and this browser none it and the hub had alike. */
function hasNone(key: string, s: State): boolean {
  if (!live() || port!.row(key) !== null) return false;
  const had = agreedOf(key);
  return !had?.print && !isBehind(s, had);
}

/** A change made here: told a moment after the last of them, or at once where the draft is gone. `began`: it held nothing
 *  before. */
function changed(key: string, began: boolean): void {
  if (over || !port || !isDraftTarget(key)) return;
  const s = stateOf(key);
  s.fresh = (began || s.fresh) && hasNone(key, s);
  s.typed = Date.now();
  s.mine = s.since = true;
  // Typed anew, the same words again too: what was refused before says nothing of them.
  s.refused = null;
  s.passing = false;
  [s.past, s.pastBefore] = [Math.max(s.past, s.pastBefore), 0];
  if (!live()) return;
  if (s.timer) clearTimeout(s.timer);
  // Read once the whole change is in: a draft is written a part at a time.
  s.timer = setTimeout(() => now(key), PUSH_MS);
  queueMicrotask(() => s.mine && !s.moving && !hasDraft(key) && now(key));
}

function now(key: string, urgent = false): void {
  const s = stateOf(key);
  if (s.timer) clearTimeout(s.timer);
  s.timer = null;
  s.due = true;
  settle(key, urgent);
}

/** Tells the hub now of a draft changed on this page (its composer left, or another thread opened); of every one with no key. */
export function flushDraftSync(key?: string): void {
  for (const [k, s] of [...states]) if (s.mine && (key === undefined || k === key)) now(k, key === undefined);
}

/**
 * What a message sent from the composer of `key` says of its draft (`draft` of `thread.send`, `thread.steer` and
 * `thread.send_attached`), for the hub to let it go in the same write: nothing where the hub keeps none, or the composer
 * is none it knows. Taken once, as Send is pressed: a draft typed after that is a later one, and stays. `waits`: the
 * message goes only later (its files are still on their way), so the emptied draft is told of by itself.
 */
export function sentDraft(key: string, opts: { waits?: boolean } = {}): { draft?: { target: string; client_updated_at: number } } {
  if (over || !port?.on() || !isDraftTarget(key)) return {};
  const s = stateOf(key);
  const at = Math.max(Date.now(), clockOf(key, s));
  s.known = at;
  if (!opts.waits) [s.sentUntil, s.message] = [Date.now() + SENT_MS, { at, out: 0, rev: 0, was: 0 }];
  return { draft: { target: key, client_updated_at: at } };
}

/** A command left this page for the hub, `answer` to come: one that says a draft (`sentDraft`) lets it go as the hub takes
 *  it, and until this device's copy shows so, what the copy says of that draft may be from before. */
export function draftSaid(args: unknown, answer: Promise<unknown>): void {
  const said = (args as { draft?: { target?: unknown; client_updated_at?: unknown } } | null)?.draft;
  const key = text(said?.target);
  const s = states.get(key);
  if (over || !s?.sentUntil || s.message.at !== said!.client_updated_at) return;
  const { message } = s;
  message.out++;
  void answer
    .catch(() => null)
    .then((a) => {
      message.out--;
      const { ok, rev } = (a ?? {}) as { ok?: unknown; rev?: unknown };
      if (ok === true) message.rev = Math.max(message.rev, count(rev));
      if (!over) settle(key);
    });
}

/** A new thread's draft moved to another place's composer: the hub moves its own, once it has what this device had. */
function moving(from: string, to: string): () => void {
  if (!live() || !isDraftTarget(from) || !isDraftTarget(to)) return () => (changed(from, false), changed(to, true));
  const a = stateOf(from);
  const b = stateOf(to);
  const free = hasNone(to, b);
  const print = printOf(wireOf(keptDraft(from)));
  now(from, true);
  a.moving = b.moving = true;
  b.since = true;
  return () => {
    const at = Math.max(Date.now(), a.known + 1, b.known + 1);
    a.known = b.known = at;
    const settled = () => {
      a.moving = b.moving = false;
      b.out--;
    };
    b.out++;
    ask(from, a, "composer_draft.transfer", { from, to, client_updated_at: at, origin_device: origin() }, (r) => {
      settled();
      const why = skipped(r);
      if (r.ok && !why) {
        a.acked = Math.max(a.acked, r.rev);
        b.acked = Math.max(b.acked, r.rev);
        // What the hub never took of it (too long, say) is not what it moved; that, and what was typed in either
        // meanwhile, is told of after.
        const whole = a.took === print || agreedOf(from)?.print === print;
        agree(from, a, at, r.rev, "");
        agree(to, b, at, r.rev, whole ? print : "?");
      } else if (why === "cleared") letGoAt(b, at);
      // Moved here just now, onto a composer with none: let go there before then was another, as with words typed.
      b.fresh = free && why === "cleared" && b.since;
      a.due = b.due = true;
      settle(to);
    });
  };
}

/** A row came, changed or went: the draft under `target` looked at again. */
export const draftRowChanged = (target: string): void => settle(target);

/** The copy came on, its rows told (`DraftPort.rev`): what it lacked before is looked at again. */
export function draftsCameOn(): void {
  if (!live()) return;
  const keys = [...awaited];
  awaited.clear();
  for (const key of keys) settle(key);
}

/** The line opened: the catch-up that follows is of the hub as it is now, which has all it ever said before, unless it is
 *  back at an older copy of its own (`wentBack`). What it said until now, of a message sent too, is no longer waited for. */
export function draftsLineOpened(): void {
  for (const s of states.values()) {
    s.message.was = Math.max(s.message.was, s.message.rev);
    s.acked = s.seen = s.message.rev = 0;
  }
}

/** The copy caught up: every draft either side holds, or held, is looked at, and what this device has to tell is told. */
export function draftsCaughtUp(): void {
  if (!live()) return;
  const whose = port!.whose();
  if (!whose) return;
  begin(whose);
  const keys = new Set([...agreedKeys(), ...draftKeys(), ...port!.targets()].filter(isDraftTarget));
  for (const key of keys) {
    const s = stateOf(key);
    // Words from before then are no news: let go meanwhile, they are not said over that.
    s.fresh = s.since = false;
    [s.past, s.pastBefore] = [0, Math.max(s.past, s.pastBefore)];
    if (s.passing) [s.refused, s.passing] = [null, false];
    s.due = true;
    s.caught = true;
    settle(key);
  }
  const gone = [...keys].map((key) => ({ key, had: agreedOf(key) })).filter(({ had }) => had && !had.print);
  gone.sort((a, b) => b.had!.at - a.had!.at);
  for (const [i, { key, had }] of gone.entries()) if (i >= GONE_MOST || had!.at < Date.now() - GONE_MS) writeKept(nameOf(key), null);
}

/** This device signed out: this page neither sends nor takes in anything more. */
function stop(): void {
  over = true;
  for (const s of states.values()) for (const t of [s.timer, s.again]) if (t) clearTimeout(t);
  states.clear();
  unkept.clear();
  awaited.clear();
}

let started = false;
/** Gives this the hub to carry drafts to and from; called again, another. */
export function syncDraftsWith(to: DraftPort): void {
  port = to;
  over = false;
  if (started) return;
  started = true;
  onDraftKept(changed);
  onDraftMoved(moving);
  // Signed out, here or in another tab: only this device's copies go.
  onDraftsWiped(stop);
  if (typeof window !== "undefined") {
    // What is kept of the hub goes only as another tab signs out: known by that where there is no journal to say so.
    window.addEventListener("storage", (e) => {
      if (e.storageArea && e.storageArea !== localStorage) return;
      if (e.key === null || (e.key === OF && e.newValue === null)) return stop();
      // Another tab heard the hub, or its own copy: this one's may not have come to that.
      if (over || !e.key.startsWith(nameOf("")) || !e.newValue) return;
      const key = e.key.slice(nameOf("").length);
      const rev = agreedOf(key)?.rev ?? 0;
      if (rev > revIn(e.oldValue)) stateOf(key).acked = Math.max(stateOf(key).acked, rev);
    });
    const leaving = () => {
      if (over) return;
      // What each composer's field holds is kept first.
      flushDrafts();
      flushDraftSync();
    };
    window.addEventListener("pagehide", leaving);
    window.addEventListener("blur", () => over || flushDraftSync());
    document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && leaving());
  }
  // A journal that never answers holds nothing back for good.
  void Promise.race([draftsPutRight(), new Promise((r) => setTimeout(r, 5_000))]).then(() => {
    looked = true;
    draftsCaughtUp();
  });
}
