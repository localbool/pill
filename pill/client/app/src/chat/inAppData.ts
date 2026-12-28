// What the In-app chat reads and how it writes: the member's In-app channel (a `channel` row on `dev.pill.inapp`), its
// conversation (`channel.in_app_feed`), read again whenever the assistant's thread or the channel moves on (their rows'
// revisions, which the sync keeps live, so nothing polls), and the member's sends and tapbacks, drawn at once and put
// right by the hub's answer. One copy of the feed for the page: the sidebar's count and the chat read the same.
//
// The tests and the screenshots put in a stand-in (`__pill.inApp.standIn`, never in a shipped build): a channel row and
// a feed, the sends applied to it, with no hub behind them.

import { createEffect, createMemo, createRoot, createSignal, runWithOwner, untrack } from "solid-js";
import type { Accessor } from "solid-js";
import type { Row } from "@pill/sync";
import { read, status, the, useRow, useRows } from "../sync";
import { act } from "../assistant/data";
import { announce } from "../shell/Announcer";
import type { DictationHandle } from "../dictation/session";
import { EMPTY_FEED, feedKey, inAppOn, isInAppChannel, laterMark, markWhenInUse, readFeed, refetchOn, unreadKey, unreadNow, withPending } from "./inApp";
import type { Feed, FeedFile, FeedMessage, FeedReaction, Tapback, UnreadRead } from "./inApp";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/chat";

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));

// ------------------------------------------------------------------ the stand-in

interface StandIn {
  channel: Row;
  feed: Feed;
}
const [standInSig, setStandInSig] = createSignal<StandIn | null>(null, { ownedWrite: true });
/** Puts in (or takes out) a stand-in channel and conversation: the tests' and the screenshots' only. */
export function standIn(s: { channel?: Row; feed?: Partial<Feed> } | null): void {
  if (!s) return void setStandInSig(null);
  const channel: Row = { name: "In-app", plugin: "dev.pill.inapp", assistant: true, setting_up: false, line: {}, settings: { notifications: true, typing_indicators: true, reactions: true }, rev: 1, ...(s.channel ?? {}) };
  const read = readFeed(s.feed ?? {});
  setStandInSig({ channel, feed: { ...read, channel: read.channel ?? str(channel.name), thread: read.thread ?? "thr_in_app_stand_in" } });
}
export const usingStandIn = (): boolean => !!standInSig();

// ------------------------------------------------------------------ the channel

/** The member's In-app channel row, if they have one (the newest by name order when, oddly, there are several). */
export function useInAppChannel(): Accessor<Row | null> {
  const channels = useRows("channel", () => ({ kind: "channel", order: [{ field: "name" }] }));
  return createMemo(() => standInSig()?.channel ?? channels().find(isInAppChannel) ?? null);
}

/** Whether the member can text their assistant in the app now: an In-app channel, on. */
export function useInAppOn(): Accessor<boolean> {
  const c = useInAppChannel();
  return createMemo(() => inAppOn(c()));
}

/** A setting of the channel's (`notifications`, `typing_indicators`, `reactions`): on unless it says off. */
export const settingOn = (row: Row | null | undefined, name: "notifications" | "typing_indicators" | "reactions"): boolean => ((row?.settings ?? {}) as Row)[name] !== false;

// ------------------------------------------------------------------ the feed

const [feedSig, setFeedSig] = createSignal<Feed>(EMPTY_FEED, { ownedWrite: true });
const [loadedSig, setLoadedSig] = createSignal(false, { ownedWrite: true });
const [failedSig, setFailedSig] = createSignal(false, { ownedWrite: true });
/** What this device sent that the hub's feed does not hold yet. */
const [pendingSig, setPendingSig] = createSignal<FeedMessage[]>([], { ownedWrite: true });
/**
 * The member's tapbacks given here, over the feed's until a feed read that began after the hub took them says them:
 * `after` is the number of reads begun when the hub answered (Infinity while it has not), so a read already on its
 * way never takes one off that it could not have seen (H-3).
 */
const [tapsSig, setTapsSig] = createSignal<Record<string, { t: Tapback | null; after: number }>>({}, { ownedWrite: true });
/** Reads of the feed begun so far. */
let begun = 0;
let reading: Promise<void> | null = null;
let again = false;

async function fetchFeed(channel: string): Promise<void> {
  if (reading) {
    again = true;
    return reading;
  }
  reading = (async () => {
    do {
      again = false;
      const n = ++begun;
      try {
        const got = readFeed(await read("channel.in_app_feed", channel ? { channel } : {}));
        setFeedSig(got);
        setFailedSig(false);
        // Sends the feed now holds are no longer pending; tapbacks the hub took before this read began are its own now.
        const known = new Set(got.messages.flatMap((m) => [m.message_id, ...(m.client_msg_id ? [`c:${m.client_msg_id}`] : [])]));
        setPendingSig((p) => p.filter((m) => !known.has(m.message_id) && !(m.client_msg_id && known.has(`c:${m.client_msg_id}`))));
        setTapsSig((t) => Object.fromEntries(Object.entries(t).filter(([, v]) => v.after >= n)));
      } catch {
        setFailedSig(true);
      }
      setLoadedSig(true);
    } while (again);
  })().finally(() => {
    reading = null;
  });
  return reading;
}

/** The assistant's thread, for its state (a turn running or not): the dots, and when to read again. */
function useAssistantThread(): Accessor<Row | null | undefined> {
  const ws = useRows("workspace", () => ({ kind: "workspace" }));
  return useRow("thread", () => (standInSig() ? null : str(ws()[0]?.assistant_thread) || null));
}

/**
 * The conversation, as the hub says it with what this device sent and gave since put in: read when the In-app channel's
 * row moves on (every In-app change bumps it) or the assistant's turn starts or ends (`feedKey`), never on the
 * thread's own progress and never on a timer. Only the open chat reads it whole.
 */
export function useInAppFeed(): { feed: Accessor<Feed>; loaded: Accessor<boolean>; failed: Accessor<boolean>; reload: () => void } {
  const channel = useInAppChannel();
  const thread = useAssistantThread();
  const refetch = refetchOn<Row | null | undefined, Row | null | undefined>(feedKey, (c) => void fetchFeed(str(c?.name)));
  createEffect(
    () => (standInSig() ? null : ([channel(), thread()] as const)),
    (got) => {
      if (got) refetch(got[0], got[1]);
    },
  );
  const feed = createMemo<Feed>(() => {
    const s = standInSig();
    const base = s ? s.feed : feedSig();
    return applyTaps(withPending(base, pendingSig()), tapsSig());
  });
  return {
    feed,
    loaded: () => !!standInSig() || loadedSig(),
    failed: () => !standInSig() && failedSig(),
    reload: () => {
      const c = untrack(channel);
      if (c) void fetchFeed(str(c.name));
    },
  };
}

/** The member's tapbacks given here, over the feed's: their earlier one taken off, the new one (if any) on. */
function applyTaps(feed: Feed, taps: Record<string, { t: Tapback | null }>): Feed {
  const ids = Object.keys(taps);
  if (!ids.length) return feed;
  const reactions = { ...feed.reactions };
  for (const id of ids) {
    const theirs: FeedReaction[] = (reactions[id] ?? []).filter((r) => r.by !== "member");
    const t = taps[id]!.t;
    reactions[id] = t ? [...theirs, { emoji: t, by: "member", at: Date.now() }] : theirs;
  }
  return { ...feed, reactions };
}

// ------------------------------------------------------------------ read, for every count

/**
 * How far the member has read the chat (IM-2): the hub keeps it on his member row (`in_app_read_at`), synced to every
 * device of his, moved on by `member.mark_in_app_read` (which the copy draws at once, `@pill/sync` predict.ts). This
 * page's own mark stands over it while the hub has not said it yet (and is the stand-in's only one).
 */
const [markSig, setMarkSig] = createSignal<number | null>(null, { ownedWrite: true });
/** The newest mark sent from this page: never sent again, nor an older one. */
let sentMark = 0;

/** The mark the member row says now (outside any page: read from the copy); null with none. */
function heldMark(): number | null {
  try {
    const me = status()?.member;
    const v = me ? the().row("member", me)?.in_app_read_at : undefined;
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * The chat was read up to `at` (its newest assistant message on screen): nothing up to then counts as unread, here at
 * once and on every device of the member's once the hub has it. Never back, never sent twice.
 */
export function markInAppRead(at: number): void {
  const read = Math.floor(Number(at));
  if (!Number.isFinite(read) || read <= 0) return;
  const was = untrack(markSig);
  if (was !== null && read <= was) return;
  setMarkSig(read);
  if (untrack(standInSig) || read <= sentMark) return;
  const held = heldMark();
  if (held !== null && read <= held) return;
  const sentBefore = sentMark;
  sentMark = read;
  // Refused or not sent: this mark is let go here, so the count comes back and the next look sends it again.
  const undo = () => {
    if (untrack(markSig) === read) setMarkSig(was);
    if (sentMark === read) sentMark = sentBefore;
  };
  void act("member.mark_in_app_read", { read_at: read }).then((out) => !out.ok && undo(), undo);
}

// What this device kept before the mark was synced (`pill.in_app.seen`): sent once as the member's mark (the hub keeps
// only a newer one), then let go.
const LEGACY_SEEN_KEY = "pill.in_app.seen";
let legacyDone = false;
function migrateLegacySeen(hubMark: number | null): void {
  if (legacyDone) return;
  legacyDone = true;
  try {
    const raw = globalThis.localStorage?.getItem(LEGACY_SEEN_KEY);
    globalThis.localStorage?.removeItem(LEGACY_SEEN_KEY);
    const v = raw == null ? NaN : Number(raw);
    if (Number.isFinite(v) && v > 0 && (hubMark === null || v > hubMark)) markInAppRead(v);
  } catch {
    // Nothing kept to carry over.
  }
}

/** The member's read mark: his row's (the stand-in's feed's), or this page's own when it is newer. */
export function useInAppReadAt(): Accessor<number | null> {
  const me = useRow("member", () => status()?.member ?? null);
  const hub = createMemo<number | null>(() => {
    const s = standInSig();
    if (s) return s.feed.in_app_read_at ?? null;
    const v = me()?.in_app_read_at;
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  });
  createEffect(
    () => (standInSig() ? undefined : me() ? hub() : undefined),
    (held) => {
      if (held !== undefined) migrateLegacySeen(held);
    },
  );
  return createMemo(() => laterMark(hub(), markSig()));
}

/**
 * How many of the assistant's messages the member has not read, the same on every screen of his (Home's row, the
 * rail, the dock and the app's badge): the hub's count (`unread_count`), read with `{ after: mark, limit: 100 }` only
 * when the channel's row or the mark moves on, never the whole feed while the chat is closed. Read here further than
 * the hub has heard, the count drops at once.
 */
export function useInAppUnread(): Accessor<number> {
  return sharedCount().count;
}
/**
 * Whether the count is known yet: its first read answered (or the stand-in in). Until then the count says 0 for
 * nothing more than not knowing, which the OS badge never takes for "none unread".
 */
export function useInAppUnreadKnown(): Accessor<boolean> {
  return sharedCount().known;
}
/** The one count of the page, made the first time a screen asks for it and kept: one read of the feed for all. */
let shared: { count: Accessor<number>; known: Accessor<boolean> } | null = null;
const sharedCount = () => (shared ??= runWithOwner(null, () => createRoot(countUnread))!);

function countUnread(): { count: Accessor<number>; known: Accessor<boolean> } {
  const channel = useInAppChannel();
  const readAt = useInAppReadAt();
  const [got, setGot] = createSignal<UnreadRead | null>(null, { ownedWrite: true });
  let gen = 0;
  const refetch = refetchOn(
    (c: Row | null, mark: number | null) => unreadKey(c, mark),
    (c: Row | null) => {
      const mine = ++gen;
      const mark = untrack(readAt);
      void read("channel.in_app_feed", { channel: str(c?.name), ...(mark !== null ? { after: mark } : {}), limit: 100 }).then(
        (raw) => {
          if (mine !== gen) return;
          const f = readFeed(raw);
          setGot({ messages: f.messages, count: f.unread_count ?? null, readAt: f.in_app_read_at ?? null });
        },
        () => {},
      );
    },
  );
  createEffect(
    () => (standInSig() ? null : ([channel(), readAt()] as const)),
    (now) => {
      if (now) refetch(now[0], now[1]);
    },
  );
  const count = createMemo(() => {
    const s = standInSig();
    const mark = readAt();
    if (s) return unreadNow({ messages: s.feed.messages, count: s.feed.messages.length, readAt: null }, mark);
    return unreadNow(got(), mark);
  });
  return { count, known: () => !!standInSig() || got() !== null };
}

// ------------------------------------------------------------------ writing

let made = 0;
const clientId = () => `c${Date.now().toString(36)}${(++made).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A file sent from here: as the hub keeps it, its preview drawn from this device until the feed says it. */
export interface Sending extends FeedFile {
  /** A local picture of it, while the hub's is not in (an object URL). */
  local?: string;
}

/**
 * A message waiting its turn in its channel's one line (`queue`): what was typed, and (spoken) its recording still being
 * written down. `settle` answers whoever sent it, once it went (or why not).
 */
interface Queued {
  cid: string;
  /** The message as drawn at Send: what goes, its words completed once spoken (never read back from the drawn list,
   *  whose new value is read only once its update has run). */
  msg: FeedMessage;
  channel: string;
  typed: string;
  handle: DictationHandle | null;
  off: () => void;
  settle: (why: string | null) => void;
}
/** Each channel's line, oldest first: typed and spoken messages alike go one at a time, in the order sent. */
const queues = new Map<string, Queued[]>();
/** The channels whose line is being worked through now: one pump at a time each. */
const pumping = new Set<string>();
/** Messages whose spoken words failed, by their client id: Try again writes them down again (if kept), Delete lets them go. */
const spokenFailed = new Map<string, Queued>();

/** What was typed, with the spoken words after it, as the mic puts them (`InAppChat`'s `onText`). */
export const withSpoken = (typed: string, words: string): string => (typed.trim() ? `${typed.replace(/\s+$/, "")} ${words}` : words);

const patchPending = (cid: string, f: (m: FeedMessage) => FeedMessage | null) =>
  setPendingSig((p) => p.flatMap((x) => (x.client_msg_id === cid ? ((y) => (y ? [y] : []))(f(x)) : [x])));

function enqueue(q: Queued): void {
  const line = queues.get(q.channel) ?? [];
  line.push(q);
  queues.set(q.channel, line);
  void pump(q.channel);
}

/**
 * Works through a channel's line, one message at a time, each delivered (its answer awaited) before the next goes: the
 * oldest goes once its words are written down, typed ones behind it wait. One whose spoken words failed steps aside,
 * drawn with why (Try again, Delete), so a failure never holds back what was said after it; Try again joins the end.
 */
async function pump(channel: string): Promise<void> {
  if (pumping.has(channel)) return;
  pumping.add(channel);
  try {
    for (;;) {
      const line = queues.get(channel);
      const q = line?.[0];
      if (!line || !q) break;
      const h = q.handle;
      if (h?.state() === "transcribing") break;
      line.shift();
      if (h?.state() === "error") {
        spokenFailed.set(q.cid, q);
        const why = h.error() ?? t("chat.notWritten");
        patchPending(q.cid, (m) => ({ ...m, transcribing: undefined, failed: why, spokenFailed: { retryable: h.canRetry() } }));
        announce(t("chat.notSentWhy", { why }));
        q.settle(why);
        continue;
      }
      q.off();
      if (h?.state() === "cancelled") {
        patchPending(q.cid, () => null);
        q.settle(null);
        continue;
      }
      const ready: FeedMessage = h ? { ...q.msg, text: withSpoken(q.typed, h.text() ?? ""), pending: true, failed: undefined, transcribing: undefined, spokenFailed: undefined } : q.msg;
      if (h) patchPending(q.cid, () => ready);
      let why: string | null;
      try {
        why = await deliver(channel, ready);
      } catch {
        why = t("chat.notSent");
      }
      q.settle(why);
    }
  } finally {
    pumping.delete(channel);
  }
}

/**
 * Sends a message: drawn at once (pending), then as the hub keeps it, in turn behind any sent before it in this channel
 * (one still being written down holds it). A refusal leaves it with the reason and Try again. Says the reason when
 * refused.
 */
export function sendInApp(channel: string, text: string, files: readonly Sending[], replyTo: string | null): Promise<string | null> {
  return new Promise((settle) => void put(channel, text, files, replyTo, null, settle));
}

/** A message drawn at once in the feed and put in its channel's line. Answers its client id. */
function put(channel: string, text: string, files: readonly Sending[], replyTo: string | null, handle: DictationHandle | null, settle: (why: string | null) => void): string {
  const client_msg_id = clientId();
  const mine: FeedMessage = { message_id: `pending-${client_msg_id}`, side: "out", text, attachments: files.map((f) => ({ id: f.id, name: f.name, media_type: f.media_type, image: f.image })), at: Date.now(), client_msg_id, pending: true, ...(handle ? { transcribing: true } : {}), ...(replyTo ? { reply_to: replyTo } : {}) };
  setPendingSig((p) => [...p, mine]);
  const q: Queued = { cid: client_msg_id, msg: mine, channel, typed: text, handle, off: () => {}, settle };
  if (handle) q.off = handle.listen(() => queueMicrotask(() => void pump(channel)));
  enqueue(q);
  return client_msg_id;
}

async function deliver(channel: string, m: FeedMessage): Promise<string | null> {
  const s = untrack(standInSig);
  if (s) {
    // The stand-in keeps it as the hub would: with an id, delivered.
    const kept: FeedMessage = { ...m, message_id: `inapp_${m.client_msg_id}`, pending: false };
    delete kept.failed;
    setPendingSig((p) => p.filter((x) => x.client_msg_id !== m.client_msg_id));
    setStandInSig({ ...s, feed: { ...s.feed, messages: [...s.feed.messages, kept] } });
    return null;
  }
  const out = await act("channel.in_app_send", {
    channel,
    text: m.text,
    ...(m.attachments.length ? { attachments: m.attachments.map((f) => f.id) } : {}),
    ...(m.reply_to ? { reply_to: m.reply_to } : {}),
    client_msg_id: m.client_msg_id,
  });
  if (!out.ok) {
    setPendingSig((p) => p.map((x) => (x.client_msg_id === m.client_msg_id ? { ...x, failed: out.reason } : x)));
    return out.reason;
  }
  const id = str(out.output.message_id);
  const at = Number(out.output.at) || m.at;
  // Kept: no longer pending, under the hub's id, until the feed read next holds it.
  setPendingSig((p) => p.map((x) => (x.client_msg_id === m.client_msg_id ? { ...x, ...(id ? { message_id: id } : {}), at, pending: false, failed: undefined } : x)));
  return null;
}

/**
 * Sends a message whose spoken words are still being written down (`dictation/session.ts` `detach`): drawn at once in
 * the feed, "Transcribing…", and sent (its typed words, the spoken ones after them, its files and its reply) as soon as
 * they are, in its channel's line with every other message, wherever the member has gone meanwhile. Answers its client id.
 */
export function sendInAppWhenTranscribed(channel: string, text: string, files: readonly Sending[], replyTo: string | null, handle: DictationHandle): string {
  return put(channel, text, files, replyTo, handle, () => {});
}

/** Where a message waits in its channel's line, if it does. */
function queued(cid: string): { line: Queued[]; at: number } | null {
  for (const line of queues.values()) {
    const at = line.findIndex((q) => q.cid === cid);
    if (at >= 0) return { line, at };
  }
  return null;
}

/** A message still waiting on its spoken words (or failed on them), stopped: its recording let go, the message gone. */
export function cancelInAppTranscribing(clientMsgId: string): void {
  const w = queued(clientMsgId);
  const q = w ? w.line.splice(w.at, 1)[0]! : spokenFailed.get(clientMsgId);
  spokenFailed.delete(clientMsgId);
  patchPending(clientMsgId, () => null);
  if (!q) return;
  q.off();
  q.handle?.cancel();
  q.settle(null);
  void pump(q.channel);
}

/** A refused send, sent again. */
export function retryInApp(channel: string, clientMsgId: string): Promise<string | null> {
  // Its spoken words failed: written down again from the recording kept, then sent in turn, at the end of the line.
  const w = spokenFailed.get(clientMsgId);
  if (w) {
    if (!w.handle?.canRetry()) return Promise.resolve(null);
    spokenFailed.delete(clientMsgId);
    patchPending(clientMsgId, (m) => ({ ...m, pending: true, failed: undefined, spokenFailed: undefined, transcribing: true }));
    w.handle.retry();
    return new Promise((settle) => {
      w.settle = settle;
      enqueue(w);
    });
  }
  const m = untrack(pendingSig).find((x) => x.client_msg_id === clientMsgId);
  if (!m) return Promise.resolve(null);
  const again: FeedMessage = { ...m, pending: true, failed: undefined };
  setPendingSig((p) => p.map((x) => (x.client_msg_id === clientMsgId ? again : x)));
  return deliver(channel, again);
}

/** A refused send thrown away (its recording too, if its spoken words failed). */
export function dropInApp(clientMsgId: string): void {
  if (spokenFailed.has(clientMsgId) || queued(clientMsgId)) return cancelInAppTranscribing(clientMsgId);
  setPendingSig((p) => p.filter((x) => x.client_msg_id !== clientMsgId));
}

/** Gives a tapback, or takes the member's off (`null`). Drawn at once; a refusal puts it back. */
export async function reactInApp(channel: string, messageId: string, tapback: Tapback | null, had: Tapback | null): Promise<string | null> {
  // A press of its own: a later press on the same message wins over what this one's answer does.
  const mine = { t: tapback, after: Infinity };
  setTapsSig((t) => ({ ...t, [messageId]: mine }));
  const forget = () =>
    setTapsSig((t) => {
      if (t[messageId] !== mine) return t;
      const next = { ...t };
      delete next[messageId];
      return next;
    });
  const s = untrack(standInSig);
  if (s) {
    const theirs = (s.feed.reactions[messageId] ?? []).filter((r) => r.by !== "member");
    setStandInSig({ ...s, feed: { ...s.feed, reactions: { ...s.feed.reactions, [messageId]: tapback ? [...theirs, { emoji: tapback, by: "member", at: Date.now() }] : theirs } } });
    forget();
    return null;
  }
  const out = await act("channel.in_app_react", tapback ? { channel, message_id: messageId, emoji: tapback } : { channel, message_id: messageId, emoji: had ?? "love", remove: true });
  if (!out.ok) {
    forget();
    return out.reason;
  }
  // Taken: the first read begun from now on says it, and only that one may let it go.
  setTapsSig((t) => (t[messageId] === mine ? { ...t, [messageId]: { t: tapback, after: begun } } : t));
  return null;
}

/** Clears the page's copy (a test's fresh start). */
export function resetInApp(): void {
  setMarkSig(null);
  sentMark = 0;
  setFeedSig(EMPTY_FEED);
  setLoadedSig(false);
  setFailedSig(false);
  setPendingSig([]);
  setTapsSig({});
  // Every line let go: recordings cancelled, senders answered, nothing left to pump.
  for (const q of [...[...queues.values()].flat(), ...spokenFailed.values()]) {
    q.off();
    q.handle?.cancel();
    q.settle(null);
  }
  queues.clear();
  spokenFailed.clear();
}

// ------------------------------------------------------------------ in use

/**
 * Whether the In-app chat is in use on this screen (`chatInUse`: on screen, not under a phone's root list, not behind
 * the App lock, the app in front and focused). Said by the app's runtime (`shell/BridgeRuntime.tsx`), the same truth it
 * tells the hub with the focus; the stand-in's tests and screenshots set it themselves.
 */
const [inUseSig, setInUseSig] = createSignal(false, { ownedWrite: true });
export const inAppInUse = (): boolean => inUseSig();
export function setInAppInUse(on: boolean): void {
  setInUseSig(on);
}

/**
 * Keeps the member's read mark at the newest of the assistant's messages while the chat is in use (`inAppInUse`),
 * and only then: opened, a new one come in, or the chat coming back into use (the window focused, the App lock opened,
 * a phone's root list taken down, the page shown again). Read on every device of his (`member.mark_in_app_read`).
 */
export function useSeenWhileShown(feed: Accessor<Feed>): void {
  createEffect(
    () => [inUseSig(), feed().messages.reduce((n, m) => (m.side === "in" && m.at > n ? m.at : n), 0)] as const,
    ([inUse, newest]) => void markWhenInUse(inUse, newest, markInAppRead),
  );
}
