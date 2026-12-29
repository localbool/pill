// Which folders the workspace's threads read and write on its machines, as Settings draws it: the workspace's word
// (`Workspace.folder_access`), a machine's (`Node.folder_access`), a project's (`settings.folder_access`) and a
// project's on one machine (`settings.folder_access_machines`). The hub decides (`effective_folder_access`,
// `crates/proto/src/rows.rs`); this reads the same rows the same way, so a page says what holds. Pure: no page, no sync.

import "../i18n/catalogs/en/fleet";
import { t } from "../i18n/t";
import { awaySaid } from "./placesWords";
import { factComma } from "./commas";

export type FolderMode = "all_folders" | "fine_grained";
/** A control's value: a mode, or "" for none of its own (Inherit). */
export type FolderPick = FolderMode | "";

type Row = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const isObj = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);

export const ACCESS_WORDS = { get all_folders() { return t("fleet.folderAccess.allFolders"); }, get fine_grained() { return t("fleet.folderAccess.fineGrained"); }, get readWrite() { return t("fleet.folderAccess.readWrite"); }, get inherited() { return t("fleet.folderAccess.inherited"); }, get none() { return t("fleet.folderAccess.none"); }, get varies() { return t("fleet.folderAccess.varies"); } } as const;

/** The choices of a machine's control, a project's, and a machine's inside a project's sheet. */
export const ACCESS_CHOICES: ReadonlyArray<{ value: FolderPick; name: string }> = [
  { value: "", get name() { return t("fleet.folderAccess.inherit"); } },
  { value: "all_folders", get name() { return ACCESS_WORDS.all_folders; } },
  { value: "fine_grained", get name() { return ACCESS_WORDS.fine_grained; } },
];

/** A mode as a row holds it, or none. One from a newer hub reads as the narrower: never as every folder. */
export function modeOf(raw: unknown): FolderMode | null {
  const v = str(raw);
  if (!v) return null;
  return v === "all_folders" ? "all_folders" : "fine_grained";
}

/** The workspace's word: every folder unless it says otherwise. */
export const workspaceMode = (ws: Row | null | undefined): FolderMode => modeOf(ws?.folder_access) ?? "all_folders";
/** A machine's own word, or none. */
export const machineMode = (node: Row | null | undefined): FolderMode | null => modeOf(node?.folder_access);

const settingsOf = (project: Row | null | undefined): Row => (isObj(project?.settings) ? project.settings : {});
/** A project's own word on every machine, or none. */
export const projectMode = (project: Row | null | undefined): FolderMode | null => modeOf(settingsOf(project).folder_access);

export type MachineOverride = { node: string; mode: FolderMode };
/** The machines a project is told apart on, each once: one named twice is the narrower. */
export function overridesOf(project: Row | null | undefined): MachineOverride[] {
  const raw = settingsOf(project).folder_access_machines;
  const out = new Map<string, FolderMode>();
  for (const one of Array.isArray(raw) ? raw : []) {
    const node = isObj(one) ? str(one.node) : "";
    const mode = isObj(one) ? modeOf(one.mode) : null;
    if (!node || !mode) continue;
    const had = out.get(node);
    out.set(node, had && had !== mode ? "fine_grained" : mode);
  }
  return [...out].map(([node, mode]) => ({ node, mode }));
}

/** What holds on `node` for a thread of `project` (none: outside every project), as `effective_folder_access` reads it. */
export function effectiveMode(ws: Row | null | undefined, node: Row, project?: Row | null): FolderMode {
  const own = overridesOf(project).find((o) => o.node === str(node.id));
  if (own) return own.mode;
  return inheritedMode(ws, node, project);
}

/** [`effectiveMode`] with no word of the project's for that machine: what a machine set to Inherit has. */
export function inheritedMode(ws: Row | null | undefined, node: Row, project?: Row | null): FolderMode {
  const p = projectMode(project);
  const n = machineMode(node);
  if (p && n) return p === n ? p : "fine_grained";
  return p ?? n ?? workspaceMode(ws);
}

/** What a control on Inherit stands on: "Inherited, All folders". */
export const inheritedLine = (mode: FolderMode): string => `${ACCESS_WORDS.inherited}${factComma()}${ACCESS_WORDS[mode]}`;

const named = (node: Row): string => str(node.name) || t("fleet.folderAccess.machine");

/**
 * The second line of a project's Agent access. On Inherit, what its machines come to: the one mode, or that they
 * differ. Set, each machine it does not hold on (that machine's own word is narrower, or this project's sheet says
 * otherwise): "Fine-grained on Studio", two at most, the rest counted. There are two modes, so those apart share one.
 */
export function projectAccessLine(ws: Row | null | undefined, nodes: ReadonlyArray<Row>, project: Row): string {
  const own = projectMode(project);
  if (!own) {
    const modes = new Set(nodes.map((n) => effectiveMode(ws, n, project)));
    if (modes.size > 1) return `${ACCESS_WORDS.inherited}${factComma()}${ACCESS_WORDS.varies}`;
    return inheritedLine([...modes][0] ?? workspaceMode(ws));
  }
  const apart = nodes.filter((n) => effectiveMode(ws, n, project) !== own);
  if (!apart.length) return "";
  const on = [...apart.slice(0, 2).map(named), ...(apart.length > 2 ? [`+${apart.length - 2}`] : [])].join(factComma());
  return t("fleet.folderAccess.on", { words: ACCESS_WORDS[own === "all_folders" ? "fine_grained" : "all_folders"], on });
}

/** The row "Machine overrides": none, the one by its machine, or how many. */
export function overridesValue(project: Row | null | undefined, nodes: ReadonlyArray<Row>): string {
  const all = overridesOf(project);
  if (!all.length) return ACCESS_WORDS.none;
  const one = all.length === 1 ? nodes.find((n) => str(n.id) === all[0]!.node) : undefined;
  if (one) return t("fleet.folderAccess.on2", { words: ACCESS_WORDS[all[0]!.mode], named: named(one) });
  return t(all.length === 1 ? "fleet.folderAccess.overrides.one" : "fleet.folderAccess.overrides.many", { n: all.length });
}

/**
 * A machine in the list of File access: what holds there outside a project, then its drives, or what of them needs a
 * look. `drives`: how many it said (none: not read yet). Away, its drives are not known and what holds still does; `away`
 * says why, as its State does.
 */
export function machineAccessValue(mode: FolderMode, online: boolean, drives: number | null, attention: string, away?: string): string {
  if (!online) return [awaySaid(away), ACCESS_WORDS[mode]].join(factComma());
  const rest = attention || (drives === null ? "" : t(drives === 1 ? "fleet.folderAccess.drives.one" : "fleet.folderAccess.drives.many", { drives }));
  return [ACCESS_WORDS[mode], rest].filter(Boolean).join(factComma());
}

const ASKS = new Set(["workspace.set_folder_access", "node.set_folder_access", "project.set_folder_access"]);
/** Whether a command an ask carries changes folder access. */
export const isFolderAccess = (name: string): boolean => ASKS.has(name);
/** What a yes to such an ask does, as its button says it. */
export function accessAskLabel(args: Row | null | undefined): string {
  const mode = modeOf(args?.mode);
  return mode === "all_folders" ? t("fleet.folderAccess.allowAllFolders") : mode === "fine_grained" ? t("fleet.folderAccess.setFineGrained") : t("fleet.folderAccess.setInherited");
}
