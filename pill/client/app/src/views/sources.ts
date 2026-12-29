// A View's data sources (Foundations F2) as the Data sources sheet reads them: each slot the View declares, what fills
// it now and what may, said as labelled tokens (`Source · Kept in Pill`, `Mode · Read-only`), never a sentence. Pure:
// no signal, no hub. The hub answers `view_contract.bindings_list`, `.bind` and `.unbind`; nothing here names where a
// connection's data lives (the hub never says).
//
// F3: a slot also names the integrations that could fill it but are not connected for this View yet (`connectable`,
// connected read-only by default), and a connection signed in read-only where the slot and its adapter could write
// (`step_up`: its integration and profile, signed in again at a higher level only on an explicit press). Both are the
// sheet's alone: never handed to the frame.

import "../i18n/catalogs/en/views";
import { t as tr } from "../i18n/t";

export type SourceKind = "kept_in_pill" | "integration" | "synthetic";
export type SlotMode = "read_only" | "read_write";

/** A connection signed in read-only where the slot and its adapter could write: signed in again to allow writes. */
export interface StepUp {
  integration: string;
  profile: string;
}

/** An integration whose adapter provides the slot's contract, not connected for this View yet. */
export interface Connectable {
  integration: string;
  label: string;
}

/** One source a slot may be bound to: an opaque choice the hub made up, with its words. */
export interface SourceChoice {
  choice: string;
  source: SourceKind;
  label: string;
  modes: SlotMode[];
  stepUp: StepUp | null;
}

/** What fills a slot now. */
export interface SlotBound {
  /** The opaque choice it was bound with (`ch_…`), as `choices` names it; empty from a hub that says none. */
  choice: string;
  source: SourceKind;
  label: string;
  mode: SlotMode;
  generation: number;
  stepUp: StepUp | null;
}

export interface SourceSlot {
  slot: string;
  contract: string;
  declared: SlotMode;
  optional: boolean;
  bound: SlotBound | null;
  choices: SourceChoice[];
  connectable: Connectable[];
}

type Loose = Record<string, unknown>;
const obj = (v: unknown): Loose | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Loose) : null);
const text = (v: unknown, most = 120): string => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").slice(0, most) : "");
const kindOf = (v: unknown): SourceKind | null => (v === "kept_in_pill" || v === "integration" || v === "synthetic" ? v : null);
const modeOf = (v: unknown): SlotMode | null => (v === "read_only" || v === "read_write" ? v : null);
/** A catalog or profile id as the hub names it: handed on to the sign-in sheet, so nothing else is. */
const idOf = (v: unknown): string | null => (typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v) ? v : null);

/** A connection's step up, from an integration source alone; null for anything else. */
function stepUpOf(v: unknown, kind: SourceKind | null): StepUp | null {
  const o = obj(v);
  if (!o || kind !== "integration") return null;
  const integration = idOf(o.integration);
  const profile = idOf(o.profile);
  return integration && profile ? { integration, profile } : null;
}

/** One slot as the hub answered it; null for anything that is not one. */
export function slotOf(v: unknown): SourceSlot | null {
  const o = obj(v);
  if (!o || typeof o.slot !== "string" || !o.slot || typeof o.contract !== "string" || !o.contract) return null;
  const b = obj(o.bound);
  const bk = b ? kindOf(b.source) : null;
  const bm = b ? modeOf(b.mode) : null;
  const choices: SourceChoice[] = [];
  for (const c of Array.isArray(o.choices) ? o.choices : []) {
    const x = obj(c);
    const kind = x ? kindOf(x.source) : null;
    if (!x || !kind || typeof x.choice !== "string" || !x.choice) continue;
    const modes = (Array.isArray(x.modes) ? x.modes : []).map(modeOf).filter((m): m is SlotMode => m !== null);
    if (!modes.length) continue;
    choices.push({ choice: x.choice, source: kind, label: text(x.label) || sourceWord(kind), modes: [...new Set(modes)], stepUp: stepUpOf(x.step_up, kind) });
  }
  const connectable: Connectable[] = [];
  for (const c of Array.isArray(o.connectable) ? o.connectable : []) {
    const x = obj(c);
    const integration = x ? idOf(x.integration) : null;
    if (!x || !integration || connectable.some((k) => k.integration === integration)) continue;
    connectable.push({ integration, label: text(x.label) || integration });
  }
  return {
    slot: o.slot,
    contract: o.contract,
    declared: modeOf(o.declared_mode) ?? "read_only",
    optional: o.optional === true,
    bound: b && bk && bm ? { choice: typeof b.choice === "string" ? b.choice : "", source: bk, label: text(b.label) || sourceWord(bk), mode: bm, generation: typeof b.generation === "number" ? b.generation : 0, stepUp: stepUpOf(b.step_up, bk) } : null,
    choices,
    connectable,
  };
}

/** Every slot of a `view_contract.bindings_list` answer. */
export function slotsOf(answer: unknown): SourceSlot[] {
  const o = obj(answer);
  const all = o?.slots;
  return (Array.isArray(all) ? all : []).map(slotOf).filter((s): s is SourceSlot => s !== null);
}

/** A slot's name as its section heads it: `security_findings` → `Security findings`, control characters gone. */
export function slotLabel(slot: string): string {
  const t = String(slot ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : "";
}

/** A source's kind, as the sheet names it. */
export function sourceWord(kind: SourceKind): string {
  return kind === "kept_in_pill" ? tr("views.source.keptInPill") : kind === "integration" ? tr("views.source.connection") : tr("views.source.testSource");
}

/** A mode, as the sheet names it. */
export function modeWord(mode: SlotMode): string {
  return mode === "read_write" ? tr("views.source.readWrite") : tr("views.source.readOnly");
}

/** Whether a choice is the one that fills the slot now: by the opaque choice the hub bound it with, never its words. */
export function isBound(slot: SourceSlot, choice: SourceChoice): boolean {
  return !!slot.bound && !!slot.bound.choice && slot.bound.choice === choice.choice;
}

/**
 * The mode a slot is bound in with a choice: the one asked for when the choice allows it and the View declares it,
 * else what the slot holds now, else the View's own when the choice allows it, else read-only (a write the View never
 * declared is never given, and a narrower mode is always said on screen, never silent).
 */
export function modeFor(slot: SourceSlot, choice: SourceChoice, asked?: SlotMode): SlotMode {
  const allowed = (m: SlotMode) => choice.modes.includes(m) && (m === "read_only" || slot.declared === "read_write");
  for (const m of [asked, slot.bound?.mode, slot.declared]) if (m && allowed(m)) return m;
  return "read_only";
}

/** The modes the sheet offers for a slot bound to a choice: those the choice allows and the View declares. */
export function modesOffered(slot: SourceSlot, choice: SourceChoice): SlotMode[] {
  return (["read_only", "read_write"] as const).filter((m) => choice.modes.includes(m) && (m === "read_only" || slot.declared === "read_write"));
}

/** A slot's facts, as labelled tokens: its contract, what fills it, its mode, and whether it must be filled. */
export function slotFacts(slot: SourceSlot): Array<{ k: string; v: string }> {
  return [
    { k: tr("views.source.contract"), v: slot.contract },
    { k: tr("views.source.source"), v: slot.bound ? slot.bound.label : tr("views.source.unbound") },
    { k: tr("views.source.mode"), v: slot.bound ? modeWord(slot.bound.mode) : modeWord(slot.declared) },
    { k: slot.optional ? tr("views.sources.optional") : tr("views.sources.required"), v: slot.bound ? tr("views.source.bound") : tr("views.source.unbound") },
  ];
}

/**
 * Each connection of a slot that could be signed in again to allow writes (the bound one first), once: only for a
 * View that declares writes, whatever the hub says.
 */
export function stepUpsOf(slot: SourceSlot): Array<StepUp & { label: string }> {
  if (slot.declared !== "read_write") return [];
  const out: Array<StepUp & { label: string }> = [];
  const from = [...(slot.bound?.stepUp ? [{ stepUp: slot.bound.stepUp, label: slot.bound.label }] : []), ...slot.choices.map((c) => ({ stepUp: c.stepUp, label: c.label }))];
  for (const f of from) {
    const s = f.stepUp;
    if (s && !out.some((o) => o.integration === s.integration && o.profile === s.profile)) out.push({ ...s, label: f.label });
  }
  return out;
}

/** What the sign-in sheet is asked for (`openSetup`, less its `onDone`): a level of `settings/integrations/types`. */
export interface SetupAsk {
  integration: string;
  again?: string;
  /** Left out: the sheet's own start, the highest level the integration offers. */
  level?: "read_only" | "standard";
  project?: string;
}

/**
 * Connect an integration for a slot: at the sheet's own start, the highest level offered, as every connect is. The
 * View's slot holds itself to reads where it declares them (its adapter's mode), whatever the profile may do.
 */
export function connectAsk(c: Connectable, project: string | null): SetupAsk {
  return { integration: c.integration, ...(project ? { project } : {}) };
}

/** Sign a read-only connection in again at the standard level, so the slot may write. */
export function stepUpAsk(s: StepUp, project: string | null): SetupAsk {
  return { integration: s.integration, again: s.profile, level: "standard", ...(project ? { project } : {}) };
}

/** A refusal from the hub, as the sheet's one line says it: a reason, never a code or an id. */
export function refusalWords(err: unknown): string {
  const m = typeof (err as { message?: unknown })?.message === "string" ? (err as { message: string }).message : String(err ?? "");
  const t = m.replace(/\b(?:spg|prj|mem|thr|lea|vcl)_[0-9A-Za-z]+\b/g, "").replace(/\s+/g, " ").trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : tr("views.source.notChanged");
}
