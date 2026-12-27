// The hub's side of what the composer keeps for every device of the member's: prompt snippets (`synced_snippets`, C12;
// `thread/slash/snippets.ts`) and unsent drafts (`synced_drafts`, C13; `draftSync.ts`). Neither knows the engine: here
// each is given the device's copy of the hub's rows, the hub's word on whether it offers them, and a way to send. The
// two parts are offered apart, and nothing is sent of one that is not (`features.ts`).

import type { Row, Status } from "@pill/sync";
import { onDraftsWiped } from "./drafts";
import { draftRowChanged, draftSaid, draftsCameOn, draftsCaughtUp, syncDraftsWith } from "./draftSync";
import type { DraftAnswer, DraftRow } from "./draftSync";
import { hasFeatureIn } from "./features";
import type { ProductFeatureId } from "./features";
import { the } from "./sync";
import { snippetRowsChanged, snippetsCaughtUp, syncSnippetsWith } from "./thread/slash/snippets";
import type { SnippetAnswer, SnippetRow } from "./thread/slash/snippets";

/** What this needs of the engine (`Pill`). */
export interface ComposerHub {
  /** The engine's own status, never the page's quieted one: a line going is known at once. */
  readonly status: Status;
  watchList(spec: { kind: string }, fn: (keys: string[]) => void): () => void;
  watchRow(kind: string, key: string, fn: (row: Row | null) => void): () => void;
  onStatus(fn: (s: Status) => void): () => void;
  onCaughtUp(fn: () => void): () => void;
  send(name: string, args: never): { answer: Promise<unknown> };
  onSent(fn: (name: string, args: unknown, answer: Promise<unknown>) => void): () => void;
}

/** What a status says of the copy's revision is told a moment before the rows it counts. */
const ROWS_MS = 50;

/** Every row of a kind the copy holds, each kept current. `told`: the keys whose row came, changed or went. `listed`: once,
 *  as the copy first says which there are. */
function follow(hub: ComposerHub, kind: string, told: (keys: string[]) => void, listed = () => {}) {
  const rows = new Map<string, { row: Row | null; stop: () => void }>();
  let top = 0;
  let keys: string[] | undefined;
  hub.watchList({ kind }, (now) => {
    const first = keys === undefined;
    keys = now;
    const here = new Set(now);
    const went = [...rows.keys()].filter((k) => !here.has(k));
    for (const k of went) (rows.get(k)!.stop(), rows.delete(k));
    for (const k of now) {
      if (rows.has(k)) continue;
      const held = { row: null as Row | null, stop: () => {} };
      rows.set(k, held);
      held.stop = hub.watchRow(kind, k, (row) => {
        held.row = row;
        if (!row) return;
        top = Math.max(top, Number(row.rev) || 0);
        told([k]);
      });
    }
    told(went);
    if (first) listed();
  });
  return {
    keys: () => keys,
    /** The latest revision of any row of it told: the copy has come to that, whatever the status last said. */
    top: () => top,
    /** The copy went back (its rows are sent again): what was seen in it is no word of it now. */
    back: () => void (top = 0),
    /** One row: null for none, undefined while the copy has not said. */
    row: (key: string): Row | null | undefined => (keys === undefined ? undefined : rows.has(key) ? (rows.get(key)!.row ?? undefined) : null),
  };
}

/** `fn` once what is being told now is all in, however many times it is asked for: rows come many at once, those changed
 *  before the list that says which there are. */
function once(fn: () => void): () => void {
  let soon = false;
  return () => {
    if (soon) return;
    soon = true;
    queueMicrotask(() => ((soon = false), fn()));
  };
}

/** A draft's target, from the key its row is kept under (`<member>:<target>`); null for no draft of `member`'s. */
export const targetIn = (key: string, member: string | null): string | null => (member && key.startsWith(`${member}:`) ? key.slice(member.length + 1) : null);

/** Carries snippets and drafts between this page and `hub`, for as long as the page lives. */
export function startComposerSync(hub: ComposerHub = the() as unknown as ComposerHub): void {
  const on = (id: ProductFeatureId) => hasFeatureIn(hub.status, id);
  const ready = () => hub.status.line === "open" && hub.status.caughtUp && !hub.status.signedOut;
  const send = async <T>(name: string, args: Record<string, unknown>) => (await hub.send(name, args as never).answer) as T;
  const member = () => hub.status.member;
  /** The copy's revision as its rows here are known to show it: what a status says, once those have come. */
  let rev = 0;

  const cameOn = once(draftsCameOn);
  const drafts = follow(hub, "composer_draft", (keys) => {
    for (const key of keys) {
      const target = targetIn(key, member());
      if (target) draftRowChanged(target);
    }
    cameOn();
  }, draftsCaughtUp);
  syncDraftsWith({
    on: () => on("synced_drafts"),
    ready,
    whose: () => (hub.status.hubKey && member() ? `${hub.status.hubKey}|${member()}` : null),
    row: (target) => drafts.row(`${member()}:${target}`) as DraftRow | null | undefined,
    targets: () => (drafts.keys() ?? []).flatMap((key) => targetIn(key, member()) ?? []),
    rev: () => Math.max(rev, drafts.top()),
    send: (name, args) => send<DraftAnswer>(name, args),
  });
  hub.onSent((_name, args, answer) => draftSaid(args, answer));

  const look = once(snippetRowsChanged);
  const snippets = follow(hub, "snippet", look);
  syncSnippetsWith({
    on: () => on("synced_snippets"),
    ready,
    hub: () => hub.status.hubKey ?? null,
    leads: () => hub.status.writer,
    rows: () => {
      const rows = snippets.keys()?.map((key) => snippets.row(key));
      return rows && rows.every(Boolean) ? (rows as unknown as SnippetRow[]) : null;
    },
    rev: () => Math.max(rev, snippets.top()),
    send: (name, args) => send<SnippetAnswer>(name, args),
  });
  // Signed out, here or in another tab: the hub's are never put back on this device.
  onDraftsWiped(() => syncSnippetsWith(null));

  // Caught up, its rows were told before it says so.
  const caughtUp = () => ((rev = hub.status.rev), draftsCaughtUp(), snippetsCaughtUp());
  hub.onCaughtUp(caughtUp);
  // This tab the one that writes from now on (another closed): what that one left unsent is this one's to send.
  let writer = hub.status.writer;
  let coming = false;
  const comes = () => {
    const now = hub.status.rev;
    if (now < rev) {
      rev = now;
      drafts.back();
      snippets.back();
    }
    if (now === rev || coming) return;
    coming = true;
    setTimeout(() => {
      coming = false;
      if (hub.status.rev >= now) rev = Math.max(rev, now);
      draftsCameOn();
      look();
      comes();
    }, ROWS_MS);
  };
  hub.onStatus((s) => {
    comes();
    if (s.writer && !writer) snippetsCaughtUp();
    writer = s.writer;
  });
  caughtUp();
}
