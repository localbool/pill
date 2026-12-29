// Past sessions found on the machines, as rows a person imports: what the setup guide's Memory step and Settings,
// Memory both list (`memory.detect`), what each says, what a press sends (`source.add`) and how it stands by the
// sources there are. Pure, so the tests read it with no page.
//
// A row is one harness, on one machine, from one place (`via`): folders of one home are one thing to the person, and
// another home is often another account, so a choice of its own.

import { HARNESS_IDS } from "../onboarding/data";
import { harnessId } from "../settings/harnessAuth";
import { harnessName } from "../usage/price";
import { sessionsWord } from "./count";
import "../i18n/catalogs/en/memory";
import { t } from "../i18n/t";
import { nameComma } from "../settings/commas";

type Rec = Readonly<Record<string, unknown>>;
const s = (v: unknown): string => (typeof v === "string" ? v : "");
const rec = (v: unknown): Rec => (v && typeof v === "object" ? (v as Rec) : {});
const list = (v: unknown): readonly Rec[] => (Array.isArray(v) ? v.map(rec) : []);
const squash = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, "");

// Gemini CLI is retired; its names stay so memories it made still read as its.
const NAMES: Record<string, string> = { pi: "Pi", "pi-coding-agent": "Pi", gemini: "Gemini CLI", "gemini-cli": "Gemini CLI" };
/** A harness as a person names it. */
export function harnessLabel(h: string): string {
  const k = h.trim().toLowerCase();
  if (NAMES[k]) return NAMES[k];
  const id = harnessId(k);
  const n = harnessName(id);
  return n === id ? h.charAt(0).toUpperCase() + h.slice(1) : n;
}

export interface FoundFolder {
  /** As the machine names it: what a source of it is kept under. */
  path: string;
  /** Which folder of its home, where it has several (`archive`). */
  label: string;
  count: number;
}
export interface FoundRow {
  key: string;
  node: string;
  machine: string;
  /** The machine answers now. */
  connected: boolean;
  /** The harness as the record has it (`claude-code`), else as the machine says it. */
  harness: string;
  /** As the machine says it. */
  said: string;
  name: string;
  /** The record knows this harness: only then can its sessions be imported. */
  known: boolean;
  /** A tool read for its usage alone: nothing of it is a session. */
  usageOnly: boolean;
  /** Whose sessions they are (`Orca`, `~/.claude-work`); "" for the harness's own. */
  via: string;
  /** The machine's own home folder, which `~/` is in its paths; "" where it does not say (an older one). */
  home: string;
  /** Every folder behind it that can be read, those with no session yet too. */
  folders: readonly FoundFolder[];
  /** The sessions in all of them. */
  count: number;
}

export interface FoundOptions {
  /**
   * The hub offers `onboarding_memory_import`: the folders besides a harness's own (`sessions_extra`), and the rows in
   * their set order. Without it they are each harness's own folder, as the machines say them.
   */
  extra: boolean;
  /** The machine to list first: the computer in front of the person. */
  first?: string;
}

/** The rows of what `memory.detect` found, imported or not: those with a session to import. */
export function foundRows(machines: readonly Rec[], harnessRows: readonly Rec[], { extra, first }: FoundOptions): FoundRow[] {
  const rows = new Map<string, FoundRow & { folders: FoundFolder[] }>();
  for (const m of machines)
    for (const h of list(m.harnesses)) {
      const said = s(h.harness);
      // A machine names a harness its own way ("Claude Code"); the record by its id (`claude-code`): sent as the record's.
      const record = s(harnessRows.find((r) => squash(s(r.name)) === squash(said))?.name);
      const usageOnly = h.usage_only === true;
      for (const f of [rec(h.sessions), ...(extra && !usageOnly ? list(h.sessions_extra) : [])]) {
        const path = s(f.folder);
        if (!path || f.exists !== true || (extra && s(f.unreadable))) continue;
        const via = s(f.via);
        const key = JSON.stringify([s(m.node), squash(said), via]);
        const row = rows.get(key) ?? { key, node: s(m.node), machine: s(m.name), connected: m.connected !== false, harness: record || said, said, name: harnessLabel(said), known: !!record, usageOnly, via, home: s(m.home), folders: [], count: 0 };
        rows.set(key, row);
        if (row.folders.some((x) => x.path === path)) continue;
        const count = Number(f.count ?? 0) || 0;
        row.folders.push({ path, label: s(f.label), count });
        row.count += count;
      }
    }
  const out = [...rows.values()].filter((r) => r.count > 0);
  if (!extra) return out;
  const rank = (r: FoundRow) => {
    const i = HARNESS_IDS.findIndex((id) => squash(id) === squash(r.harness));
    return i < 0 ? HARNESS_IDS.length : i;
  };
  const place = (r: FoundRow) => (first && r.node === first ? 0 : 1);
  // (a stable sort: homes beside a harness's own stay in the order the machine said them)
  return out.sort((a, b) => place(a) - place(b) || a.machine.localeCompare(b.machine) || (a.node < b.node ? -1 : a.node > b.node ? 1 : 0) || rank(a) - rank(b) || a.name.localeCompare(b.name) || Number(!!a.via) - Number(!!b.via));
}

// ------------------------------------------------------------ which of them are in Memory

/**
 * A folder's path as it is compared: one slash between names, none at the end, and on a Windows drive any case. With the
 * `home` its machine says is its own, `~` is written out as it; without, it stays. A home is never guessed from what a
 * path looks like: a folder in another account's is another folder. As the hub tells a source (`same_folder`,
 * crates/proto/src/home_folder.rs).
 */
export function plainPath(path: string, home = ""): string {
  const drive = /^[a-z]:[\\/]/i;
  home = home.trim();
  const windows = drive.test(path.trim()) || /^~\\/.test(path.trim()) || drive.test(home);
  let p = path.trim();
  if (windows) p = p.replace(/\\/g, "/");
  // (`/.` is the root itself, never no path)
  p = p.replace(/\/{2,}/g, "/").replace(/(?:\/\.)+(?=\/|$)/g, "") || (p && "/");
  if (p.length > 1) p = p.replace(/\/$/, "");
  if (windows) p = p.toLowerCase();
  return home && /^~(\/|$)/.test(p) ? plainPath(home) + p.slice(1) : p;
}

/**
 * The source a folder is in Memory as, if it is: the same node and path, as the record keys one; else one of the same
 * harness whose path is that folder written another way: from `~/` or whole, where the machine says its home (the hub
 * then refuses it as there already), and with `extra` its separators (a slash at its end).
 */
export function sourceOf(row: Pick<FoundRow, "node" | "harness" | "home">, path: string, sources: readonly Rec[], extra: boolean): Rec | undefined {
  const here = sources.filter((x) => s(x.node) === row.node);
  const same = here.find((x) => s(x.path) === path);
  if (same || !(extra || row.home)) return same;
  const plain = plainPath(path, row.home);
  return here.find((x) => {
    const f = rec(x.format);
    return f.kind === "harness" && squash(s(f.harness)) === squash(row.harness) && plainPath(s(x.path), row.home) === plain;
  });
}

/** How a row stands: not all of it in Memory, or all of it: being read, read, not readable, or its machine away. */
export type RowState = "new" | "reading" | "read" | "failed" | "offline";
export interface RowNow {
  state: RowState;
  /** The sessions in it that Memory has the folder of, and those it has not. */
  had: number;
  left: number;
  /** The folders not in Memory: what a press sends. */
  missing: readonly FoundFolder[];
  /** The sources that could not be read, by the path each is kept under. */
  failed: readonly string[];
}

const kindOf = (source: Rec): string => s(source.state) || s(rec(source.state).kind);

/** `taken`: folders the hub took a moment ago, by {@link folderKey}, whose sources are not in this device's copy yet. */
export function rowNow(row: FoundRow, sources: readonly Rec[], extra: boolean, taken?: ReadonlySet<string>): RowNow {
  const at = row.folders.map((f) => {
    const source = sourceOf(row, f.path, sources, extra);
    return { f, source, in: !!source || !!taken?.has(folderKey(row.node, f.path)) };
  });
  const left = at.reduce((n, x) => n + (x.in ? 0 : x.f.count), 0);
  const read = at.filter((x) => x.f.count > 0);
  const kinds = read.map((x) => (x.source ? kindOf(x.source) : "indexing"));
  const state: RowState = left > 0 ? "new" : kinds.includes("failed") ? "failed" : kinds.includes("offline") ? "offline" : kinds.includes("indexing") ? "reading" : "read";
  return { state, had: row.count - left, left, missing: at.filter((x) => !x.in).map((x) => x.f), failed: read.filter((x) => x.source && kindOf(x.source) === "failed").map((x) => s(x.source!.path)) };
}
export const folderKey = (node: string, path: string): string => `${node}\n${path}`;

// ------------------------------------------------------------ what is sent, and what is said

export interface SourceAdd extends Record<string, unknown> {
  node: string;
  path: string;
  name: string;
  format: { kind: "harness"; harness: string };
}
const named = (row: FoundRow, f: FoundFolder): string => [titleOf(row), f.label].filter(Boolean).join(" ");
/** A row's `source.add`s: one for each folder not in Memory yet. `many`: there are several machines, so its name says which. */
export const addsOf = (row: FoundRow, missing: readonly FoundFolder[], many: boolean): SourceAdd[] =>
  missing.map((f) => ({
    node: row.node,
    path: f.path,
    name: many ? t("memory.found.onMachine", { name: named(row, f), machine: row.machine }) : named(row, f),
    format: { kind: "harness", harness: row.harness },
  }));
/** A row in one name: `Codex`, `Codex (Orca)`. */
export const titleOf = (row: FoundRow): string => (row.via ? `${row.name} (${row.via})` : row.name);
/** Whether the machines are several, so that a source's name says its own. */
export const severalMachines = (machines: readonly Rec[]): boolean => new Set(machines.map((m) => s(m.node))).size > 1;

/**
 * What a row says under its name, fact by fact: its machine (`machine`: where it is worth saying), whose sessions they
 * are, and how many; `more` where part of them is in Memory already.
 */
export function lineOf(row: FoundRow, { machine, more = 0 }: { machine: boolean; more?: number }): string[] {
  return [machine ? row.machine : "", row.via, row.usageOnly ? t("memory.found.usageOnly") : more ? sessionsWord(more, true) : sessionsWord(row.count)].filter(Boolean);
}

/** The apps a person may know their sessions by, best known first; one not here comes after, as it was said. */
const APPS = ["T3 Code", "Orca", "Conductor", "Paradev", "Emdash"];
/** The harnesses those apps run. */
const RUN = new Set(["claudecode", "codex"]);
/** The apps on the machines of these rows that have run what is listed, by name. */
export function appsOf(machines: readonly Rec[], rows: readonly FoundRow[]): string[] {
  const nodes = new Set(rows.filter((r) => RUN.has(squash(r.harness))).map((r) => r.node));
  const said = new Set(machines.filter((m) => nodes.has(s(m.node))).flatMap((m) => (Array.isArray(m.apps) ? m.apps.map(s).filter(Boolean) : [])));
  const rank = (a: string) => (APPS.includes(a) ? APPS.indexOf(a) : APPS.length);
  return [...said].sort((a, b) => rank(a) - rank(b));
}
/** `Includes T3 Code and Orca.`; three are named at the most. "" for none. */
export function appsLine(apps: readonly string[]): string {
  if (!apps.length) return "";
  const named = apps.length > 3 ? [...apps.slice(0, 3), "others"] : apps;
  return t("memory.found.includes", { named: named.length === 1 ? named[0]! : t("memory.found.and", { named: named.slice(0, -1).join(nameComma()), named2: named.at(-1)! }) });
}
