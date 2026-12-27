// Where a run starts (spec 18 rev 6, docs/microvm.md): one of three kinds of
// target, always read from Places (`places.targets`), never a fixed list. And
// a node's Isolated VM as its row carries it: the member's settings (`vm`) and
// what the node last said of its machine (`microvm`).

import type { Row } from "./frames.js";
import type { ReachCtx, Reaching } from "./reach.js";

/** The three kinds, in the order they are offered. */
export type TargetKind = "sandbox" | "vm" | "node";
export const TARGET_KINDS: readonly TargetKind[] = ["sandbox", "vm", "node"];

/** One target as the hub offers it: `target` is the id a command takes, `label` the name a screen shows. */
export interface PlaceTarget {
  target: string;
  kind: TargetKind;
  label: string;
  available: boolean;
  reason?: string | null;
}

export interface TargetGroup {
  kind: TargetKind;
  name: string;
  targets: PlaceTarget[];
}

/** `places.targets`' answer. */
export interface PlaceTargets {
  groups: TargetGroup[];
  default?: string | null;
  safest?: string | null;
  /**
   * The work's reach as the hub reads it, told to the member's screens only: through parents the device never holds
   * (removed, or past what it watches). Left out by a hub that does not say it, and for the workspace with no work.
   */
  reaching?: Reaching;
}

const isKind = (k: unknown): k is TargetKind => k === "sandbox" || k === "vm" || k === "node";
const text = (v: unknown) => (typeof v === "string" ? v : "");

/**
 * `places.targets`' answer made safe to draw: groups in the order they are offered, each target with an id and a
 * name, and no empty group. Anything the hub did not say is left out, never guessed.
 */
export function targetsOf(answer: unknown): PlaceTargets {
  const a = (answer ?? {}) as Row;
  const raw = Array.isArray(a.groups) ? (a.groups as Row[]) : [];
  const groups: TargetGroup[] = [];
  for (const kind of TARGET_KINDS) {
    const g = raw.find((x) => x && x.kind === kind);
    if (!g) continue;
    const targets = (Array.isArray(g.targets) ? (g.targets as Row[]) : [])
      .filter((t) => t && text(t.target) && text(t.label))
      .map((t) => ({ target: text(t.target), kind: isKind(t.kind) ? t.kind : kind, label: text(t.label), available: t.available !== false, ...(text(t.reason) ? { reason: text(t.reason) } : {}) }));
    if (targets.length) groups.push({ kind, name: text(g.name), targets });
  }
  const reaching = reachingFromJson(a.reaching);
  return { groups, default: text(a.default) || null, safest: text(a.safest) || null, ...(reaching ? { reaching } : {}) };
}

/** A string, or null, as a reach side says it; anything else (a key left out among them) is not one. */
const nameOr = (v: unknown): string | null | undefined => (v === null ? null : typeof v === "string" && v ? v : undefined);

/** Every key a reach side says, each always said (`null` when it has none), as the hub writes it. */
const CTX_KEYS = ["project", "compartment", "sealed", "root", "line"] as const;

function reachCtxFromJson(raw: unknown): ReachCtx | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Row;
  if (!CTX_KEYS.every((k) => k in r)) return undefined;
  const sealed = r.sealed;
  if (typeof sealed !== "boolean") return undefined;
  const project = nameOr(r.project);
  const compartment = nameOr(r.compartment);
  const root = nameOr(r.root);
  const line = nameOr(r.line);
  if (project === undefined || compartment === undefined || root === undefined || line === undefined) return undefined;
  return { project, compartment, sealed, root, line };
}

/**
 * The hub's `reaching` (`own`, `root`, `between`), or nothing when it said none or said it in any other shape: a
 * malformed one is never half read.
 */
export function reachingFromJson(raw: unknown): Reaching | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Row;
  const own = reachCtxFromJson(r.own);
  const root = reachCtxFromJson(r.root);
  if (!own || !root || !Array.isArray(r.between)) return undefined;
  const between: ReachCtx[] = [];
  for (const b of r.between as unknown[]) {
    const ctx = reachCtxFromJson(b);
    if (!ctx) return undefined;
    between.push(ctx);
  }
  return { own, root, between };
}

/** Every target, in the order offered. */
export const allTargets = (t: PlaceTargets): PlaceTarget[] => t.groups.flatMap((g) => g.targets);

/** A target's name, or empty when the targets do not hold it. */
export const targetLabel = (t: PlaceTargets, target: string | null | undefined): string => (target ? (allTargets(t).find((x) => x.target === target)?.label ?? "") : "");

/** The kind a target id names (`vm:…` is an Isolated VM), or null. */
export function kindOfTarget(target: string | null | undefined): TargetKind | null {
  const k = (target ?? "").split(":", 1)[0];
  return isKind(k) ? k : null;
}

// ------------------------------------------------------------ a node's Isolated VM

export type VmState = "booting" | "running" | "sleeping" | "stopping";

export interface ActiveVm {
  id: string;
  compartment?: string;
  thread_id?: string;
  label: string;
  started_at: number;
  idle_since?: number | null;
  state: VmState;
}

/** How a node's VMs reach the network (`VmNetwork`, crates/proto/src/vm.rs). Left out, the internet and the local network. */
export interface VmNetwork {
  /** Any network at all. Off: no run can reach its model, and the hub refuses it. */
  on: boolean;
  /** The local network: the member's other devices, and what the machine shares with them. */
  lan: boolean;
  tailnet: boolean;
}

/** A node's Isolated VM as a screen draws it. */
export interface VmView {
  /** The node's machine can run one. A node that never said is not available. */
  available: boolean;
  /** Why not, as the node said it (`no KVM`); empty when it gave none. */
  reason: string;
  enabled: boolean;
  idleSleepMs: number;
  /** How many run at once, and what each may take. */
  maxVms: number;
  memoryMb: number;
  cpus: number;
  network: VmNetwork;
  active: ActiveVm[];
}

/** What a screen offers (docs/microvm.md): idle sleep in minutes, the memory cap in GB. */
export const VM_SLEEP_MINUTES: readonly number[] = [2, 5, 15, 30];
export const VM_MEMORY_GB: readonly number[] = [1, 2, 4, 8];
export const VM_IDLE_SLEEP_MS = 5 * 60_000;
export const VM_MEMORY_MB = 2048;
export const VM_MAX_VMS = 2;
export const VM_CPUS = 2;

const VM_STATES: readonly VmState[] = ["booting", "running", "sleeping", "stopping"];

/**
 * A node row's Isolated VM: the record's settings (`vm`) over what the node last said (`microvm`, its `settings`
 * when the row has no `vm` yet). The same shape `places.list` gives each machine (`microvm` with `enabled`,
 * `idle_sleep_ms`, `memory_mb`) reads too.
 */
export function vmOf(node: Row | null | undefined): VmView {
  const n = (node ?? {}) as Row;
  const report = (n.microvm ?? null) as Row | null;
  const set = ((n.vm ?? report?.settings ?? report ?? {}) as Row) || {};
  const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : d);
  const net = (set.network && typeof set.network === "object" ? set.network : {}) as Row;
  const active = (Array.isArray(report?.active_vms) ? (report!.active_vms as Row[]) : [])
    .filter((v) => v && text(v.id))
    .map((v) => ({
      id: text(v.id),
      ...(text(v.compartment) ? { compartment: text(v.compartment) } : {}),
      ...(text(v.thread_id) ? { thread_id: text(v.thread_id) } : {}),
      label: text(v.label),
      started_at: Number(v.started_at ?? 0) || 0,
      idle_since: typeof v.idle_since === "number" ? v.idle_since : null,
      state: (VM_STATES as readonly unknown[]).includes(v.state) ? (v.state as VmState) : "booting",
    }));
  return {
    available: report?.available === true,
    reason: text(report?.reason),
    enabled: set.enabled !== false,
    idleSleepMs: num(set.idle_sleep_ms, VM_IDLE_SLEEP_MS),
    maxVms: num(set.max_vms, VM_MAX_VMS),
    memoryMb: num(set.memory_mb, VM_MEMORY_MB),
    cpus: num(set.cpus, VM_CPUS),
    network: { on: net.on !== false, lan: net.lan !== false, tailnet: net.tailnet === true },
    active,
  };
}

/** The choices with the current value kept among them, in order: a value set elsewhere stays selectable. */
export function withCurrent(options: readonly number[], current: number): number[] {
  return options.includes(current) ? [...options] : [...options, current].sort((a, b) => a - b);
}

/** Idle sleep and memory as their choices name them: minutes and GB, a fraction kept when it is one. */
export const sleepMinutes = (ms: number) => Math.round((ms / 60_000) * 100) / 100;
export const memoryGb = (mb: number) => Math.round((mb / 1024) * 100) / 100;

/**
 * A node that is a machine of its own: not revoked, not a sandbox a provider started, and not an Agent-Managed server
 * an integration's agent attached (`agent_managed`: shown under Cloud sandboxes, never a machine or a target).
 */
export const isMachine = (node: Row | null | undefined): boolean => !!node && !node.revoked && !text(node.sandbox) && !node.agent_managed;
