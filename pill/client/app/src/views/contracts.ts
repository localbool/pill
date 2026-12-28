// A View's Data Contract slots on the host (Foundations F2): the lease the hub gives this mount (`view_contract.open`,
// for the version the frame actually shows, never the live row's), every read and write under it, and each change of a
// slot the hub tells the member's devices (`view_contract_changed`) passed to the View as `{ seq, kind }` alone.
//
// The lease is let go (and opened again on the next call) when the mounted version moves on, when a slot is `reset`
// or `unavailable`, when its generation is not the one the lease was given, when the line to the hub opens again, or
// when the hub marks an answer `lease_gone` (the lease itself dead: never for one slot left unbound, an op refused or a
// rate limit, so reading an unbound optional slot never cancels its bound siblings). Every call is held to the lease
// it started under: a read answered after that lease was let go (a rebind, a new version, the mount closed) is never
// handed to the View; it is answered `{ ok: false, code: "unavailable" }` instead, so a source swapped out under a read
// can never show its rows in the source that replaced it. A write that was sent and whose answer is lost (the line
// failed, or its lease went meanwhile) may have been taken: it is answered `unknown_outcome`, never `unavailable`;
// so is a write whose prepare answer is lost (the hub may have sent it to Inbox, where it may still run).
//
// A write (F3) is never taken on the frame's word: `view_contract.write` refuses every one (`confirmation_required`).
// The host prepares it (`view_contract.prepare`: the hub's intent, its effect and the row before and after), shows the
// member its own sheet (`mutation`, drawn by the app, never in the frame), and commits only what the member approved
// there (`view_contract.commit`). An intent the hub sent to Inbox (`inbox_ask`) is committed once the Ask is approved:
// Check again commits it, and an Ask not yet answered (`pending`) keeps the sheet open, the intent unspent. The
// member's Cancel is `denied` (for a write confirmed on the host's sheet, its Close and the sheet taken down by another
// too). The mount closed, the lease let go or the sheet left (`away`) with it open is `unavailable` for a write
// confirmed on the host's sheet, never sent; `unknown_outcome` once a commit was out, and always for one waiting on
// Inbox: kept by the hub, it may still run once its Ask is answered, resumed under the next lease or on another device.
// Nothing the frame says (`pill.confirm` included) ever approves one. The intent, the Ask, the rows before and after
// and `lease_gone` are the host's alone.
//
// A write confirmed on the host's sheet is let go with its lease. One waiting on its Inbox Ask is not: the member may
// leave the View to answer it (the phone's Dock: View → Inbox → back), so the hub keeps it and tells the next lease of
// the View it (`view_contract.open`'s `resume`). The host checks each once under that lease (approved meanwhile, it
// runs) and, still waiting, shows its sheet again, said Waiting, once no other write's sheet is open (never over a
// fresh one); Cancel there lets it go at once. Nothing of it is the frame's: no call of the View's waits on it, and the
// View reads the rows it changed as any other change.
//
// The hub's `seq` counts per hub process and starts again when it does: a gap is never told. So whenever the line
// opens again (a reconnect, a resume, a hub started again), every slot followed is told `{ seq: 0, kind: "reset" }`
// and reads again, and the lease is opened afresh.
//
// Pure: the hub's read and its feed are handed in, so the tests drive it with no page.

import type { ContractCallOpts } from "../sidebar-pages/types";
import "../i18n/catalogs/en/views";
import { t } from "../i18n/t";

/** One change of a slot as the member's devices hear it (`@pill/sync`'s `ViewContractChange`). */
export interface ContractChange {
  page: string;
  slot: string;
  seq: number;
  kind: string;
  generation: number;
}

/** What a write does, as the hub classed it. */
export type MutationEffect = "write" | "destructive" | "external" | "sensitive" | "costly";
export const MUTATION_EFFECTS: readonly MutationEffect[] = ["write", "destructive", "external", "sensitive", "costly"];

/**
 * The member's press on the host's sheet: Confirm or Check again, or Cancel (for a write confirmed on the sheet, its
 * Close and dismissals too). `away`: the sheet left without the member's Cancel, never a Cancel: taken down with its
 * View (unmounted), Back (popstate), and for a write waiting on Inbox its Close, Escape, a press outside or a swipe, or
 * another sheet displacing it. A write waiting on Inbox left `away` is kept for its next mount; only Cancel lets it go.
 */
export type MutationChoice = "approve" | "cancel" | "away";

/** A prepared write as the host's sheet shows it: never its intent or Ask id, never to the frame. */
export interface MutationConfirm {
  slot: string;
  /** The slot's contract, as the lease was given it (`work.items@1`); empty when the hub named none. */
  contract: string;
  op: string;
  effect: MutationEffect;
  /** Confirmed on this sheet (`host`), or approved in Inbox first (`inbox`). */
  gate: "host" | "inbox";
  /** The row as it is (`{ id, rev, ...fields }`); null for a new one. */
  before: Record<string, unknown> | null;
  /** The row as it would be. */
  after: Record<string, unknown>;
  /** When the hub lets the intent go (ms); null when it said none. */
  expiresAt: number | null;
}

/** The host's sheet for one prepared write, as the lease drives it. */
export interface MutationPrompt {
  /** The member's next press. */
  next(): Promise<MutationChoice>;
  /** A commit is out: the sheet's actions wait. */
  busy(on: boolean): void;
  /** The Inbox Ask is not answered yet: the sheet stays open, said Waiting. */
  waiting(): void;
  /** Taken down: answered, or let go with its lease. */
  done(): void;
}

export interface ContractDeps {
  page: () => string;
  /** The version the frame shows now (the mounted one: a dirty mount keeps its own). */
  version: () => number;
  read: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  onChanged: (fn: (change: ContractChange) => void) => () => void;
  /**
   * Whether this hub offers slots at all (`view_data_contracts`), asked at each call. Off, no lease is opened, nothing is
   * read, written or heard of the hub, and every call is `unavailable`. Left out: on.
   */
  enabled?: () => boolean;
  /** Each time the line to the hub opens again (`@pill/sync`'s `onLineOpen`): left out, never heard. */
  onLineOpen?: (fn: () => void) => () => void;
  /** The host's own sheet for a prepared write. Left out, no write is ever approved (each is `denied`). */
  mutation?: (c: MutationConfirm) => MutationPrompt;
}

/** The hub's answer that a lease is gone or not this mount's (missing and foreign read the same). */
const GONE = { ok: false, code: "unavailable" } as const;
/** A write sent whose answer was lost: it may have been taken, so it is never said as not done. */
const UNKNOWN = { ok: false, code: "unknown_outcome" } as const;
/** A write the member did not approve (Cancel, a declined Ask, no sheet to ask on). */
const DENIED = { ok: false, code: "denied" } as const;

/** An answer as the View may read it: `ok`, `code`, `data`, `rev` and `retry_after_ms` alone (never `lease_gone`). */
function said(got: unknown): unknown {
  if (!got || typeof got !== "object" || Array.isArray(got)) return got;
  const o = got as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of ["ok", "code", "data", "rev", "retry_after_ms"]) if (k in o) out[k] = o[k];
  return out;
}

type Loose = Record<string, unknown>;
const obj = (v: unknown): Loose | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Loose) : null);

/** A write the hub kept waiting on its Inbox Ask from a mount let go, as `view_contract.open` tells the next lease. */
export interface Resumable {
  intent: string;
  slot: string;
  op: string;
  effect: MutationEffect;
  before: Loose | null;
  after: Loose;
  expiresAt: number | null;
}

/** `view_contract.open`'s `resume`, each well formed and Inbox-gated; anything else dropped. */
export function resumableOf(got: unknown): Resumable[] {
  const list = obj(got)?.resume;
  if (!Array.isArray(list)) return [];
  const out: Resumable[] = [];
  for (const raw of list.slice(0, 16)) {
    const o = obj(raw);
    if (!o || typeof o.slot !== "string" || !o.slot || typeof o.op !== "string" || !o.op) continue;
    const p = preparedOf({ ...o, ok: true, already_settled: false });
    if (!p || p.settled || p.gate !== "inbox") continue;
    out.push({ intent: p.intent, slot: o.slot, op: o.op, effect: p.effect, before: p.before, after: p.after, expiresAt: p.expiresAt });
  }
  return out;
}

/** A `view_contract.prepare` answer the host can act on; null for a refusal or anything else. */
export type Prepared =
  | { settled: true; result: unknown }
  | { settled: false; intent: string; gate: "host" | "inbox"; effect: MutationEffect; before: Loose | null; after: Loose; expiresAt: number | null };

export function preparedOf(got: unknown): Prepared | null {
  const o = obj(got);
  if (!o || o.ok !== true) return null;
  if (o.already_settled === true) return { settled: true, result: o.result };
  const intent = typeof o.intent === "string" && o.intent ? o.intent : null;
  const gate = o.decision === "host_confirm" ? "host" : o.decision === "inbox_ask" ? "inbox" : null;
  const after = obj(o.after);
  const before = o.before === null || o.before === undefined ? null : obj(o.before);
  if (!intent || !gate || !after || (o.before !== null && o.before !== undefined && !before)) return null;
  const effect = (MUTATION_EFFECTS as readonly unknown[]).includes(o.effect) ? (o.effect as MutationEffect) : "write";
  const expiresAt = typeof o.expires_at === "number" && Number.isFinite(o.expires_at) ? o.expires_at : null;
  return { settled: false, intent, gate, effect, before, after, expiresAt };
}

/**
 * Every format control and default-ignorable character (bidi overrides, zero-width, filler, variation-selector, tag and
 * the rest past the BMP), and control characters: never drawn in the host's own sheet, where they could reorder or
 * hide its words. The same set as the hub's `hidden()` (`view_contracts/mod.rs`, which is `pill_proto::is_invisible`,
 * held 1:1 across every code point by `test/view-contracts-f3.test.mjs`), plus the C0/C1 controls the hub's `clip()`
 * turns to spaces. One character, no `g`: safe for `.test()`.
 */
export const HIDDEN_CHAR =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u0600-\u0605\u061c\u06dd\u070f\u0890\u0891\u08e2\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\u{110bd}\u{110cd}\u{13430}-\u{1343f}\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0000}-\u{e0fff}]/u;
/** {@link HIDDEN_CHAR}, every one: for `.replace` (its `lastIndex` is never read). */
export const HIDDEN = new RegExp(HIDDEN_CHAR.source, "gu");

/** One field of a row, as the sheet draws it: a word, a number, or the value's JSON cut short. */
export function fieldValue(v: unknown, most = 200): string {
  if (v === null || v === undefined) return "";
  let t: string;
  if (typeof v === "string") t = v;
  else if (typeof v === "number" || typeof v === "boolean") t = String(v);
  else {
    try {
      t = JSON.stringify(v) ?? "";
    } catch {
      t = "";
    }
  }
  t = t.replace(HIDDEN, "");
  return t.length > most ? `${t.slice(0, most - 1)}…` : t;
}

/** A prepared write's fields before and after (`id` and `rev` apart), each said changed or not, in the row's order. */
export function mutationFields(before: Loose | null, after: Loose): Array<{ field: string; before: string | null; after: string; changed: boolean }> {
  const keys = [...new Set([...Object.keys(after), ...Object.keys(before ?? {})])].filter((k) => k !== "id" && k !== "rev");
  return keys.map((k) => {
    const was = before && k in before ? fieldValue(before[k]) : null;
    const now = fieldValue(after[k]);
    return { field: k.replace(HIDDEN, "").slice(0, 64), before: was, after: now, changed: was !== now };
  });
}

/** A write's effect, as the sheet's token says it. */
export function effectWord(e: MutationEffect): string {
  return e === "destructive" ? t("views.change.deletesData") : e === "external" ? t("views.change.reachesOutside") : e === "sensitive" ? t("views.change.sensitiveData") : e === "costly" ? t("views.change.costsMoney") : t("views.change.changesData");
}

/** A slot's, an op's or a field's name as a person reads it: `due_date` → `Due date`, hidden characters gone. */
export function humanLabel(raw: string): string {
  const t = String(raw ?? "").replace(HIDDEN, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : "";
}

/** The fields a row's own name is read from, in order. */
const NAME_FIELDS = ["title", "name", "subject", "summary", "label"] as const;

/**
 * What the sheet heads a prepared write with: the row's own name where it has one (its title, name, subject…), else
 * the change in words; under it, the slot, the row's id and whether the row is new.
 */
export function mutationSummary(c: MutationConfirm): { heading: string; headingField: string | null; sub: string[] } {
  let heading = "";
  let headingField: string | null = null;
  // The item's name as it is now (a rename shows the new one in its diff row), else as it would be.
  for (const row of [c.before, c.after]) {
    if (!row) continue;
    for (const k of NAME_FIELDS) {
      const v = row[k];
      if (typeof v !== "string") continue;
      const t = v.replace(HIDDEN, "").trim();
      if (t) {
        const cps = Array.from(t);
        heading = cps.length > 120 ? `${cps.slice(0, 119).join("")}…` : t;
        headingField = k;
        break;
      }
    }
    if (headingField) break;
  }
  if (!headingField) heading = humanLabel(c.op) || t("views.change.change");
  const rawId = c.after.id ?? c.before?.id;
  const id = typeof rawId === "string" || typeof rawId === "number" ? Array.from(String(rawId).replace(HIDDEN, "")).slice(0, 40).join("") : "";
  const sub = [humanLabel(c.slot), ...(id ? [id] : []), ...(!c.before ? [t("views.change.new")] : [])].filter(Boolean);
  return { heading, headingField, sub };
}

interface Lease {
  id: string;
  version: number;
  /** Each slot's binding generation the lease was given. */
  gens: Map<string, number>;
  /** Each slot's contract, for the host's sheet. */
  contracts: Map<string, string>;
}

export interface Contracts {
  call(slot: string, op: string, input: Record<string, unknown>, opts: ContractCallOpts): Promise<unknown>;
  subscribe(slot: string, emit: (event: { seq: number; kind: string }) => void): () => void;
  /**
   * Opens the lease for the mounted version now, ahead of the View's first call (a mount with slots). Slots followed
   * while the hub did not offer them are heard from now, each told `reset` so the View reads again.
   */
  prime(): void;
  /**
   * Lets the lease go and hears nothing more of the hub, for a hub that no longer offers slots: never for good, as
   * `close` is. What the View follows is kept for the next `prime`.
   */
  drop(): void;
  /** Lets the lease go (`view_contract.close`) and hears nothing more: the mount is gone. */
  close(): void;
  /** The lease held now, for the tests. */
  readonly lease: string | null;
}

/** A prepared write as its sheet is drawn from it: the hub's intent, its gate and effect, its rows before and after. */
type Shown = Omit<Extract<Prepared, { settled: false }>, "settled">;

/** Said by a sheet's lease being let go while it waited. */
const AWAY: unique symbol = Symbol("away");

export function makeContracts(d: ContractDeps): Contracts {
  let lease: Lease | null = null;
  let opening: Promise<Lease | null> | null = null;
  // Moved on by every lease let go: a call or an open started under an older one is never answered with what it got.
  let epoch = 0;
  let closed = false;
  const heard = new Map<string, Set<(event: { seq: number; kind: string }) => void>>();
  let unhear: (() => void) | null = null;
  let unopen: (() => void) | null = null;
  const on = () => d.enabled?.() ?? true;
  // A slot is followed that the hub was not heard for (off as it was followed, or dropped since): `prime` tells it.
  let unheard = false;
  // Every host sheet open under the lease: each let go with it.
  const sheets = new Set<() => void>();
  // Waiting for no sheet to be open (a resumed write's, never drawn over a fresh one): woken as the last one closes,
  // and as the lease is let go.
  const idle = new Set<() => void>();
  const wakeIdle = () => {
    for (const r of [...idle]) r();
    idle.clear();
  };
  const whenIdle = () => new Promise<void>((r) => idle.add(r));
  // Resumed writes being checked or shown now, each by the epoch of the lease it runs under: never twice at once
  // under one lease, and never skipped by the next lease for an older one's commit still out.
  const resuming = new Map<string, number>();

  /** Lets the lease go: the hub is told (best effort), and everything started under it is dropped. */
  const drop = () => {
    epoch++;
    const was = lease;
    lease = null;
    opening = null;
    for (const away of [...sheets]) away();
    wakeIdle();
    if (was) void d.read("view_contract.close", { lease: was.id }).catch(() => {});
  };

  /** The lease for the version the frame shows, opened (or opened again) when it is not held. */
  const open = (): Promise<Lease | null> => {
    if (closed || !on()) return Promise.resolve(null);
    // Heard from the first open, followed or not: a slot rebound under a read lets its lease go.
    listen();
    const version = d.version();
    if (lease && lease.version === version) return Promise.resolve(lease);
    if (lease) drop();
    if (opening) return opening;
    const at = epoch;
    const page = d.page();
    const p = d.read("view_contract.open", { page, version }).then(
      (got) => {
        const o = (got && typeof got === "object" ? got : {}) as { lease?: unknown; slots?: unknown };
        const id = typeof o.lease === "string" && o.lease ? o.lease : null;
        if (!id) return null;
        // Let go meanwhile (closed, rebound, a new version): this lease is no one's.
        if (closed || at !== epoch) {
          void d.read("view_contract.close", { lease: id }).catch(() => {});
          return null;
        }
        const gens = new Map<string, number>();
        const contracts = new Map<string, string>();
        for (const s of Array.isArray(o.slots) ? o.slots : []) {
          const slot = s as { slot?: unknown; generation?: unknown; contract?: unknown };
          if (typeof slot.slot !== "string") continue;
          if (typeof slot.generation === "number") gens.set(slot.slot, slot.generation);
          if (typeof slot.contract === "string") contracts.set(slot.slot, slot.contract.replace(HIDDEN, "").slice(0, 120));
        }
        lease = { id, version, gens, contracts };
        const waiting = d.mutation ? resumableOf(got) : [];
        if (waiting.length) void resume(lease, waiting);
        return lease;
      },
      () => null,
    );
    const mine = p.finally(() => {
      if (opening === mine) opening = null;
    });
    opening = mine;
    return mine;
  };

  /** Tells every slot followed `event`, each listener alone (one that throws is the bridge's own). */
  const tellAll = (slot: string, event: { seq: number; kind: string }) => {
    for (const emit of [...(heard.get(slot) ?? [])]) {
      try {
        emit(event);
      } catch {
        /* the bridge's own */
      }
    }
  };

  /** The line opened again: what was missed while it was away is never told, so every slot reads again afresh. */
  const reopened = () => {
    if (closed) return;
    if (lease || opening) drop();
    for (const slot of [...heard.keys()]) tellAll(slot, { seq: 0, kind: "reset" });
  };

  /** Hears the hub's changes and the line opening again, from the first open or subscribe. */
  const listen = () => {
    if (!unhear) unhear = d.onChanged(changed);
    if (!unopen && d.onLineOpen) unopen = d.onLineOpen(reopened);
  };

  /** Hears the hub no more; what the View follows is left as it is. */
  const unlisten = () => {
    const stop = unhear;
    const stopOpen = unopen;
    unhear = null;
    unopen = null;
    stop?.();
    stopOpen?.();
  };

  /** A slot's change, as the hub tells it: the lease let go when the slot's binding moved on, then the View told. */
  const changed = (c: ContractChange) => {
    if (closed || c.page !== d.page()) return;
    const kind = c.kind === "invalidate" || c.kind === "unavailable" ? c.kind : "reset";
    const known = lease?.gens.get(c.slot);
    if (lease && (kind !== "invalidate" || (known !== undefined && known !== c.generation))) drop();
    tellAll(c.slot, { seq: typeof c.seq === "number" && c.seq >= 0 ? c.seq : 0, kind });
  };

  /**
   * An answer under `held`, as the View reads it: the hub saying the lease itself is gone (revoked before its change
   * reached this device) lets it go, opened again next time. A slot of its own refused (unbound, an op it has not)
   * keeps the lease for every other slot.
   */
  const settle = (held: Lease, got: unknown) => {
    const o = obj(got);
    if (o && o.ok === false && o.lease_gone === true && lease === held) drop();
    return said(got);
  };

  /** Tells the hub an intent is let go, not taken (best effort: an intent never committed is never run). */
  const cancel = (held: Lease, intent: string) => void d.read("view_contract.commit", { lease: held.id, intent, decision: "cancel" }).catch(() => {});

  /** A write: prepared, shown on the host's own sheet, committed only as the member approved it there. */
  const mutate = async (held: Lease, at: number, slot: string, op: string, input: Record<string, unknown>, opts: ContractCallOpts): Promise<unknown> => {
    let got: unknown;
    try {
      got = await d.read("view_contract.prepare", { lease: held.id, slot, op, input, key: opts.key, expected_rev: opts.expectedRev });
    } catch {
      // Its answer lost: the host cannot know whether the hub took it, nor its gate. One the hub sent to Inbox is kept
      // there (its Ask open, resumed under the next lease or on another device) and may still run once the member says
      // yes, so a lost prepare is `unknown_outcome`, never `unavailable`. No sheet is shown for it.
      return UNKNOWN;
    }
    const p = preparedOf(got);
    // Let go meanwhile: a write the hub already sent to Inbox is kept by it (resumed under the next lease or on another
    // device), so it may still run: `unknown_outcome`, never `unavailable`.
    if (closed || at !== epoch) return p && (p.settled || p.gate === "inbox") ? UNKNOWN : GONE;
    if (!p) {
      const o = obj(got);
      if (o && o.ok === false) return settle(held, got);
      // Neither shape: an intent it named anyway is let go.
      if (o && typeof o.intent === "string" && o.intent) cancel(held, o.intent);
      return GONE;
    }
    // The same key and input done already: its first answer, no sheet.
    if (p.settled) return settle(held, p.result);
    return confirm(held, at, slot, op, p, false);
  };

  /**
   * The host's sheet for a prepared write, until the member approves it (and, for one sent to Inbox, its Ask is
   * approved), cancels it, or it is taken down. `waiting`: shown again for a write resumed while its Ask still waits.
   */
  const confirm = async (held: Lease, at: number, slot: string, op: string, p: Shown, waiting: boolean): Promise<unknown> => {
    const prompt = d.mutation?.({ slot, contract: held.contracts.get(slot) ?? "", op, effect: p.effect, gate: p.gate, before: p.before, after: p.after, expiresAt: p.expiresAt });
    if (!prompt) {
      cancel(held, p.intent);
      return DENIED;
    }
    if (waiting) prompt.waiting();
    // A commit out now; its answer may have been taken whatever comes of it.
    let out = false;
    let cancelled = false;
    let away!: () => void;
    const gone = new Promise<typeof AWAY>((r) => (away = () => r(AWAY)));
    // Let go with the lease: an intent confirmed on this sheet is let go too, ahead of the lease (the hub commits it
    // only under that lease). One waiting on its Inbox Ask is kept: the hub resumes it under the View's next lease.
    const letGo = () => {
      if (!out && !cancelled && p.gate === "host") {
        cancelled = true;
        cancel(held, p.intent);
      }
      away();
    };
    sheets.add(letGo);
    try {
      for (;;) {
        const choice = await Promise.race([prompt.next(), gone]);
        // Taken down with its View, or left: as its lease let go, never the member's Cancel.
        if (choice === "away") letGo();
        // A write waiting on Inbox is kept by the hub: it may still run (resumed, or on another device), so it is
        // never said as not done.
        if (choice === AWAY || choice === "away" || closed || at !== epoch) return out || (!cancelled && p.gate === "inbox") ? UNKNOWN : GONE;
        if (choice !== "approve") {
          cancelled = true;
          cancel(held, p.intent);
          return DENIED;
        }
        out = true;
        prompt.busy(true);
        let answer: unknown;
        try {
          answer = await Promise.race([d.read("view_contract.commit", { lease: held.id, intent: p.intent, decision: "approve" }), gone]);
        } catch {
          return UNKNOWN;
        }
        if (answer === AWAY || closed || at !== epoch) return UNKNOWN;
        const o = obj(answer);
        // The Inbox Ask not answered yet: nothing ran, the intent kept; the sheet stays open.
        if (o && o.ok === false && o.code === "confirmation_required" && o.pending === true) {
          out = false;
          prompt.busy(false);
          prompt.waiting();
          continue;
        }
        return settle(held, answer);
      }
    } finally {
      sheets.delete(letGo);
      prompt.done();
      if (!sheets.size) wakeIdle();
    }
  };

  /**
   * Writes the hub kept waiting on their Inbox Ask from a mount let go, told with a new lease: each checked once
   * under it (approved meanwhile, it runs; declined or gone, nothing does) and, still waiting, its sheet shown again,
   * one at a time, and only once no other write's sheet is open: a fresh write's sheet is never taken down by one.
   * Nothing is answered to the frame: the View hears the rows it changed as any other change.
   */
  const resume = async (held: Lease, waiting: Resumable[]) => {
    for (const w of waiting) {
      if (closed || lease !== held) return;
      const at = epoch;
      if (resuming.get(w.intent) === at) continue;
      resuming.set(w.intent, at);
      try {
        let answer: unknown;
        try {
          answer = await d.read("view_contract.commit", { lease: held.id, intent: w.intent, decision: "approve" });
        } catch {
          continue;
        }
        if (closed || at !== epoch) return;
        const o = obj(answer);
        if (o && o.ok === false && o.code === "confirmation_required" && o.pending === true) {
          while (sheets.size > 0) {
            await whenIdle();
            if (closed || lease !== held || at !== epoch) return;
          }
          if (closed || lease !== held || at !== epoch) return;
          await confirm(held, at, w.slot, w.op, { ...w, gate: "inbox" }, true);
        } else settle(held, answer);
      } finally {
        if (resuming.get(w.intent) === at) resuming.delete(w.intent);
      }
    }
  };

  return {
    async call(slot, op, input, opts) {
      // Never sent (no lease to send it under): not done, for a write too.
      const held = await open();
      if (!held) return GONE;
      const at = epoch;
      if (op !== "list") return mutate(held, at, slot, op, input, opts);
      let got: unknown;
      try {
        got = await d.read("view_contract.read", { lease: held.id, slot, op, input });
      } catch {
        return GONE;
      }
      // Answered after its lease was let go: dropped, never shown in whatever replaced it.
      if (closed || at !== epoch) return GONE;
      return settle(held, got);
    },
    subscribe(slot, emit) {
      if (closed) return () => {};
      if (on()) listen();
      else unheard = true;
      let set = heard.get(slot);
      if (!set) heard.set(slot, (set = new Set()));
      set.add(emit);
      return () => {
        const s = heard.get(slot);
        s?.delete(emit);
        if (s && !s.size) heard.delete(slot);
      };
    },
    prime() {
      if (closed || !on()) return;
      const told = unheard;
      unheard = false;
      void open();
      if (told) for (const slot of [...heard.keys()]) tellAll(slot, { seq: 0, kind: "reset" });
    },
    drop() {
      if (closed) return;
      drop();
      unlisten();
      unheard = heard.size > 0;
    },
    close() {
      if (closed) return;
      closed = true;
      drop();
      heard.clear();
      unlisten();
    },
    get lease() {
      return lease?.id ?? null;
    },
  };
}
