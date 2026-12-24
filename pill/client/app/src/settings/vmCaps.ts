// A node's Isolated VM caps against what its machine can give (`node.capacity`): how many VMs at once, the memory
// and CPUs of each. The hub refuses a cap that overcommits the machine (`node.vm_configure`); these say the same
// before anything is sent, so a choice that cannot fit is never offered. Pure, so it is tested with no page.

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

const pos = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : d);
const at = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

/** The VM caps a node row holds (its `vm`, else what the node said), else those `node.capacity` gave; 2 and 2 by default. */
export function capsOf(node: Row | null | undefined, capacity?: Row | null): Caps {
  const n = (node ?? {}) as Row;
  const report = (n.microvm ?? null) as Row | null;
  const set = ((n.vm ?? report?.settings ?? report ?? capacity?.vm ?? {}) as Row) || {};
  return { maxVms: pos(set.max_vms, 2), memoryMb: pos(set.memory_mb, 2048), cpus: pos(set.cpus, 2) };
}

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

const gb = (mb: number) => {
  const g = Math.round((mb / 1024) * 10) / 10;
  return `${g} GB`;
};

/** What the caps use of what the machine gives, at most, when every VM is awake: `16 of 48 GB, 4 of 11 CPUs`. */
export function useLine(c: Caps, l: Limits | null): string {
  if (!l) return "";
  return `At most ${gb(c.maxVms * c.memoryMb)} of ${gb(l.safeRamMb)} and ${c.maxVms * c.cpus} of ${l.safeCpus} CPUs`;
}

/** The hub's `fits` without its prefix (`Mac Studio's Isolated VM cannot be set so: `), as a sentence. */
export function fitsWords(raw: unknown): string {
  const t = typeof raw === "string" ? raw.trim() : "";
  if (!t) return "";
  const rest = t.replace(/^.*?cannot be set so:\s*/i, "").replace(/`/g, "").replace(/\s*[\u2014\u2013]\s*/g, ", ");
  return rest ? rest[0]!.toUpperCase() + rest.slice(1) : "";
}
