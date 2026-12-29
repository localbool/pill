// Changes to a password manager source (`vault.source_update`) and to who may use a secret (`secret.set_policy`), so that
// two made close together never undo each other, nor carry one the hub refused.
//
// The hub takes a source's field whole (the scope, the machines, the settings), and a policy whole, so a change built on the
// row as last received would put back whatever another, still on its way, had just changed; one built on what is drawn
// would send again a change the hub is about to refuse. Here a change is a function of what stands, not a value:
// - it is drawn at once, over the row (`sourceAhead`, `policyAhead`);
// - the changes to one source, or one secret, go out one at a time, each worked out when its turn comes from the row and
//   every change before it that the hub took;
// - one refused goes, and those after it stand without it.
// A change the hub took is held over the row until the workspace's row itself is at the revision it was made at (`RowAt`).
// Never until the app's status says that revision: the engine says it a moment before the rows it came with, and a change
// let go in between would show what stood before it, take away a field being typed in, and be built on by its save. One the
// hub skipped, as already so, writes no row: it is held until the next that does, and says only what is kept.
//
// They go on once the page that made them is left, so the row is read from the model each time (never from a page's memo,
// which stops with its page).

import { createSignal, untrack } from "solid-js";
import type { VaultPolicy, VaultSource } from "@pill/sync";
import { plainWords } from "../shell/refusals";
import type { Wrote } from "./Form";
import { noLine, lineUp } from "./vaultParts";
import { vaultSend } from "./vaultLock";
import "../i18n/catalogs/en/settingsInline";
import { t } from "../i18n/t";

/** Something kept in the workspace's row, as the copy has it, and that row's own revision: the two come together. */
export interface RowAt<S> {
  row: S;
  rev: number;
}
/** The workspace row's own revision; 0 with no row in. */
export const revOf = (workspace: { rev?: unknown } | null | undefined): number => Number(workspace?.rev) || 0;

interface Line<S, C> {
  /** Sent, or waiting to be: in the order they were made. */
  waiting: Array<(now: S) => C>;
  /** Taken by the hub at `rev`, until the workspace's row is there. */
  taken: Array<{ change: C; rev: number }>;
  last: Promise<unknown>;
}
const [moved, setMoved] = createSignal(0, { ownedWrite: true });
const touch = () => setMoved((n) => n + 1);

/** The changes to one kind of row, a line of them for each row: `apply` says what a row is with a change made to it. */
function writesOf<S, C>(apply: (now: S, change: C) => S) {
  const lines = new Map<string, Line<S, C>>();
  const lineOf = (id: string): Line<S, C> => {
    let l = lines.get(id);
    if (!l) lines.set(id, (l = { waiting: [], taken: [], last: Promise.resolve() }));
    return l;
  };
  /** The row with what the hub took of it since, where the copy has not caught up. */
  const taken = (id: string, { row, rev }: RowAt<S>): S => {
    const l = lines.get(id);
    if (!l?.taken.length) return row;
    l.taken = l.taken.filter((t) => t.rev > rev);
    return l.taken.reduce((now, t) => apply(now, t.change), row);
  };
  return {
    /** The row as it will stand once its changes are in. */
    ahead(id: string, at: RowAt<S>): S {
      moved();
      return (lines.get(id)?.waiting ?? []).reduce((now, edit) => apply(now, edit(now)), taken(id, at));
    },
    /** Makes `edit` to the row `read` reads, sent by `out`: true once the hub took it, else why not, in plain words. */
    make(id: string, read: () => RowAt<S> | null, edit: (now: S) => C, out: (change: C) => ReturnType<typeof vaultSend>["answer"], fallback: string): Promise<Wrote> {
      if (!lineUp()) return Promise.resolve(noLine());
      const l = lineOf(id);
      l.waiting.push(edit);
      touch();
      const run = l.last.then(async (): Promise<Wrote> => {
        try {
          const now = untrack(() => ((at) => at && taken(id, at))(read()));
          if (!now) return fallback;
          const change = edit(now);
          const a = await out(change);
          if (!a.ok) return plainWords(String((a as { reason?: unknown }).reason ?? ""), fallback) || fallback;
          l.taken.push({ change, rev: Number((a as { rev?: unknown }).rev) || 0 });
          return true;
        } catch {
          return t("settingsInline.settings.couldntReachHubTryAgain");
        } finally {
          l.waiting.splice(l.waiting.indexOf(edit), 1);
          touch();
        }
      });
      l.last = run;
      return run;
    },
  };
}

// ---- A source ----

/** What the owner changes of a source here; its credential goes on its own (`VaultSources.tsx`). */
export type SourcePatch = Partial<Pick<VaultSource, "label" | "direction" | "schedule" | "mode" | "default_policy" | "locality" | "machine_pool" | "scope" | "paused" | "settings" | "node_settings">>;
/** A change, worked out from the source as it stands when its turn comes. */
export type SourceEdit = (now: VaultSource) => SourcePatch;

// One moved is no longer on hold, as the hub leaves it: never said to be in the wrong place while its row is on its way.
const statusOnceMoved = (now: VaultSource, patch: SourcePatch): VaultSource["status"] => (patch.locality && patch.locality !== now.locality ? { ...now.status, halted: false, consecutive_failures: 0 } : now.status);
const sources = writesOf<VaultSource, SourcePatch>((now, patch) => ({ ...now, ...patch, status: statusOnceMoved(now, patch) }));

/** A source as it will stand once its changes are in: what its page shows, and what the next change is made to. */
export const sourceAhead = (at: RowAt<VaultSource>): VaultSource => sources.ahead(at.row.id, at);

/** Makes `edit` to the source `read` reads: true once the hub took it, else why not, in plain words. */
export function editSource(read: () => RowAt<VaultSource> | null, edit: SourceEdit, fallback = t("settingsInline.settings.notSaved")): Promise<Wrote> {
  const id = untrack(read)?.row.id;
  if (!id) return Promise.resolve(fallback);
  return sources.make(id, read, edit, (patch) => vaultSend("vault.source_update", { id, ...patch }).answer, fallback);
}

// ---- Who may use a secret ----

/** A secret's policy as it stands, whether it is the secret's own, and the one that stands with none of its own. */
export interface PolicyStand {
  policy: VaultPolicy;
  own: boolean;
  base: VaultPolicy;
}
/** A change, worked out from the policy as it stands when its turn comes; `policyCleared` lets the secret's own go. */
export type PolicyEdit = (now: VaultPolicy) => VaultPolicy;

// `clear` is the command's word alone: never in what stands, or the next change would carry it and let everything go.
const policies = writesOf<PolicyStand, VaultPolicy>((now, next) => (next.clear ? { ...now, policy: now.base, own: false } : { ...now, policy: next, own: true }));

/** A secret's policy as it will stand once its changes are in: what a page shows. */
export const policyAhead = (secret: string, at: RowAt<PolicyStand>): PolicyStand => policies.ahead(secret, at);

/** Makes `edit` to the policy of `secret` that `read` reads: true once the hub took it, else why not, in plain words. */
export const editPolicy = (secret: string, read: () => RowAt<PolicyStand> | null, edit: PolicyEdit, fallback = t("settingsInline.settings.notSaved")): Promise<Wrote> =>
  policies.make(secret, read, (now) => edit(now.policy), (next) => vaultSend("secret.set_policy", next as unknown as Record<string, unknown>).answer, fallback);

/** A source just connected, until its row is in: its page opens on it at once, and is not yet one that is not found. */
const [coming, setComing] = createSignal<{ id: string; rev: number } | null>(null, { ownedWrite: true });
export const expectSource = (id: string, rev: number): void => void setComing({ id, rev });
/** `rev`: the workspace row's own (`revOf`), which the source comes with. */
export const sourceComing = (id: string, rev: number): boolean => coming()?.id === id && rev < coming()!.rev;
