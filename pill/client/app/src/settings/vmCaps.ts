// A node's Isolated VM caps against what its machine can give (`node.capacity`): how many VMs at once, the memory
// and CPUs of each. The hub refuses a cap that overcommits the machine (`node.vm_configure`); these say the same
// before anything is sent, so a choice that cannot fit is never offered. Pure, so it is tested with no page.

import type { VmView } from "@pill/sync";
import "../i18n/catalogs/en/settings";
import "../i18n/catalogs/en/settingsInline";
import { t } from "../i18n/t";

type Row = Record<string, unknown>;

export interface Caps {
  maxVms: number;
  memoryMb: number;
  cpus: number;
}

export interface Limits {
  safeRamMb: number;
  safeCpus: number;
  mostVmsAtCaps: number;
  mostMemoryMbPerVm: number;
  mostCpusPerVm: number;
}

const at = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

/** The caps alone of a machine's Isolated VM (`vmOf`). */
export const capsOf = (v: Caps): Caps => ({ maxVms: v.maxVms, memoryMb: v.memoryMb, cpus: v.cpus });

/** What the machine can give its VMs, once it said its memory and CPUs; null before. */
export function limitsOf(capacity: Row | null | undefined): Limits | null {
  const l = (capacity?.limits ?? null) as Row | null;
  if (!l) return null;
  return {
    safeRamMb: at(l.safe_ram_mb),
    safeCpus: at(l.safe_cpus),
    mostVmsAtCaps: at(l.most_vms_at_caps),
    mostMemoryMbPerVm: at(l.most_memory_mb_per_vm),
    mostCpusPerVm: at(l.most_cpus_per_vm),
  };
}

/** Whether these caps fit what the machine gives: each VM within its share, and all of them together. */
export function fits(c: Caps, l: Limits | null): boolean {
  if (!l) return true;
  if (l.mostMemoryMbPerVm <= 0) return false;
  return c.memoryMb <= l.mostMemoryMbPerVm && c.cpus <= l.mostCpusPerVm && c.maxVms * c.memoryMb <= l.safeRamMb && c.maxVms * c.cpus <= l.safeCpus;
}

/** The most VMs that fit at once with this memory and these CPUs each (never above 64). */
export function mostVms(c: Pick<Caps, "memoryMb" | "cpus">, l: Limits | null): number {
  if (!l) return 64;
  return Math.max(0, Math.min(64, Math.floor(l.safeRamMb / Math.max(1, c.memoryMb)), Math.floor(l.safeCpus / Math.max(1, c.cpus))));
}

export type Option = { value: number; disabled: boolean };

const keep = (values: number[], current: number) => [...new Set([...values, current])].sort((a, b) => a - b);

/** Max VMs at once: 1 up to what fits at the other caps; the current value kept, held when it no longer fits. */
export function vmCountOptions(c: Caps, l: Limits | null): Option[] {
  const top = l ? Math.max(1, mostVms(c, l)) : 8;
  const values = keep(Array.from({ length: Math.min(top, 64) }, (_, i) => i + 1), c.maxVms);
  return values.map((v) => ({ value: v, disabled: !!l && !fits({ ...c, maxVms: v }, l) }));
}

/** Memory per VM in GB steps: what one VM may have, and what this many VMs fit together. */
export const VM_GB_STEPS: readonly number[] = [1, 2, 4, 8, 16, 32, 64];
/** The least memory a VM may have (the hub's floor). */
export const VM_MEMORY_LEAST_MB = 512;
/** The memory steps offered: whole GB, and half a GB on a machine that cannot give one VM a whole GB. */
export function memorySteps(l: Limits | null): number[] {
  const steps = VM_GB_STEPS.map((g) => g * 1024);
  return l && l.mostMemoryMbPerVm < 1024 ? [VM_MEMORY_LEAST_MB, ...steps] : steps;
}
export function memoryOptions(c: Caps, l: Limits | null): Option[] {
  const most = l ? l.mostMemoryMbPerVm : 8 * 1024;
  const values = keep(
    memorySteps(l).filter((mb) => mb <= Math.max(most, l && most < 1024 ? VM_MEMORY_LEAST_MB : 1024)),
    c.memoryMb,
  );
  return values.map((mb) => ({ value: mb, disabled: !!l && !fits({ ...c, memoryMb: mb }, l) }));
}

/** CPUs per VM: what one VM may use, and what this many VMs fit together. */
export const VM_CPU_STEPS: readonly number[] = [1, 2, 4, 8, 16, 32, 64];
export function cpuOptions(c: Caps, l: Limits | null): Option[] {
  const most = l ? l.mostCpusPerVm : 4;
  const values = keep(
    VM_CPU_STEPS.filter((n) => n <= Math.max(most, 1)),
    c.cpus,
  );
  return values.map((n) => ({ value: n, disabled: !!l && !fits({ ...c, cpus: n }, l) }));
}

/** The largest step at or below `bound`, if any. */
const down = (steps: readonly number[], bound: number) => steps.filter((v) => v <= bound).pop();

/**
 * The caps held to what the machine gives, all three together: a VM's memory and CPUs within its share (kept as
 * they are when they fit, else the next step down), then as many VMs as fit at those. Caps that fit are kept.
 * Sent as one change, so no single field is ever refused for the other two (`node.vm_configure`).
 */
export function fitCaps(c: Caps, l: Limits | null): Caps {
  if (!l || fits(c, l)) return c;
  const memBound = Math.min(l.mostMemoryMbPerVm, l.safeRamMb);
  const memoryMb = c.memoryMb <= memBound ? c.memoryMb : (down([VM_MEMORY_LEAST_MB, ...VM_GB_STEPS.map((g) => g * 1024)], memBound) ?? VM_MEMORY_LEAST_MB);
  const cpuBound = Math.max(1, Math.min(l.mostCpusPerVm, l.safeCpus));
  const cpus = c.cpus <= cpuBound ? c.cpus : (down(VM_CPU_STEPS, cpuBound) ?? 1);
  const maxVms = Math.max(1, Math.min(c.maxVms, mostVms({ memoryMb, cpus }, l)));
  return { maxVms, memoryMb, cpus };
}

// ------------------------------------------------------------ the presets: Light, Balanced, Heavy

export type Tier = "light" | "balanced" | "heavy";
export const TIER_NAME: Readonly<Record<Tier, string>> = { get light() { return t("settings.vmCaps.light"); }, get balanced() { return t("settings.vmCaps.balanced"); }, get heavy() { return t("settings.vmCaps.heavy"); } };
/** What the hub starts every machine on (`VmSettings::default`). */
export const START: Caps = { maxVms: 2, memoryMb: 2048, cpus: 2 };
const MEM_STEPS = [VM_MEMORY_LEAST_MB, ...VM_GB_STEPS.map((g) => g * 1024)];
export const sameCaps = (a: Caps, b: Caps) => a.maxVms === b.maxVms && a.memoryMb === b.memoryMb && a.cpus === b.cpus;

/** The fullest caps within `share` of what the machine gives: never under `from` in any field, never over `top`; a tie goes to more VMs. */
function fill(l: Limits, share: number, from: Caps, top: Caps): Caps {
  let best = from;
  let most = -1;
  for (const cpus of VM_CPU_STEPS.filter((n) => n >= from.cpus && n <= top.cpus))
    for (const memoryMb of MEM_STEPS.filter((mb) => mb >= from.memoryMb && mb <= top.memoryMb))
      for (let maxVms = from.maxVms; maxVms <= top.maxVms; maxVms++) {
        const c = { maxVms, memoryMb, cpus };
        const ram = (maxVms * memoryMb) / l.safeRamMb;
        const cpu = (maxVms * cpus) / l.safeCpus;
        if (ram > share || cpu > share || !fits(c, l)) continue;
        const full = ram + cpu;
        if (full > most + 1e-9 || (full > most - 1e-9 && maxVms > best.maxVms)) (best = c), (most = full);
      }
  return best;
}

/**
 * The presets this machine offers, a tier that would repeat Balanced left out. None where it has no memory to give.
 * Each fits the machine, none is under the one before it in any cap, and what a machine starts on is always one of them.
 */
export function presetsOf(l: Limits | null): Partial<Record<Tier, Caps>> {
  if (!l) return { light: { ...START, maxVms: 1 }, balanced: START };
  if (l.mostMemoryMbPerVm < VM_MEMORY_LEAST_MB) return {};
  const start = fitCaps(START, l);
  const balanced = fill(l, 0.6, start, { maxVms: 8, memoryMb: 8 * 1024, cpus: 2 });
  const heavy = fill(l, 1, balanced, { maxVms: 16, memoryMb: 16 * 1024, cpus: 4 });
  const light = !sameCaps(start, balanced)
    ? start
    : start.maxVms > 1
      ? { ...start, maxVms: 1 }
      : { maxVms: 1, memoryMb: Math.max(Math.min(start.memoryMb, 1024), start.memoryMb / 2), cpus: 1 };
  return { ...(sameCaps(light, balanced) ? {} : { light }), balanced, ...(sameCaps(heavy, balanced) ? {} : { heavy }) };
}

/** The preset these caps are, or null: Custom. */
export function tierOf(c: Caps, l: Limits | null): Tier | null {
  const p = presetsOf(l);
  return (["balanced", "light", "heavy"] as const).find((t) => p[t] && sameCaps(p[t]!, c)) ?? null;
}

// ------------------------------------------------------------ how a machine's Isolated VMs stand

/** One word or two a row says of them, apart by room alone; `fault`: in the fault colour. */
export interface StandToken {
  text: string;
  fault?: boolean;
}

/** The two that wait on the member. */
export const OVER_SAID = () => t("settings.vmCaps.overLimit");
export const RUNS_FAIL_SAID = () => t("settings.vmCaps.newRunsFail");

export interface VmStand {
  state: "unavailable" | "no_room" | "off" | "over" | "on";
  /** New threads start here, and cannot run. */
  runsFail: boolean;
  /** The VMs up now: none being stopped, and none of a machine that is offline (what it last said is old). */
  active: number;
  tokens: StandToken[];
}

/**
 * The one reading of a machine's Isolated VMs: its page, the list of machines, Places' row and the list of settings all
 * say this, so they never disagree. `isDefault`: new threads start in them (`workspace.default_target`).
 */
export function vmStand(v: VmView, l: Limits | null, at: { isDefault: boolean; online: boolean }): VmStand {
  const state: VmStand["state"] = !v.available ? "unavailable" : l && l.mostMemoryMbPerVm < VM_MEMORY_LEAST_MB ? "no_room" : !v.enabled ? "off" : !fits(capsOf(v), l) ? "over" : "on";
  const active = at.online && (state === "on" || state === "over") ? v.active.filter((x) => x.state !== "stopping").length : 0;
  const runsFail = at.isDefault && ((state !== "on" && state !== "over") || !v.network.on);
  const tokens: StandToken[] = [];
  if (state === "unavailable") tokens.push({ text: t("settings.places.unavailable") });
  else if (state === "no_room") tokens.push({ text: t("settings.vmCaps.notEnoughMemory") });
  else if (state === "off") tokens.push({ text: t("settingsInline.advancedWords.off") });
  else if (state === "over") tokens.push({ text: OVER_SAID(), fault: true });
  else {
    const tier = tierOf(capsOf(v), l);
    tokens.push({ text: t("settings.places.on") }, { text: v.network.on ? (tier ? TIER_NAME[tier] : t("settingsInline.settings.custom2")) : t("settings.vmCaps.noInternet") });
    if (active) tokens.push({ text: t("settings.vmCaps.active", { active }) });
  }
  if (runsFail) tokens.push({ text: RUNS_FAIL_SAID(), fault: true });
  return { state, runsFail, active, tokens };
}
