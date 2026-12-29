// Remote commands, as Places draws them (RC-2): whether threads at other places may work on a machine, by running
// commands on it, starting threads there or moving threads onto it (`Node.remote_commands`,
// `node.remote_commands_configure`), and the standing approvals that let their commands run there unasked:
// a rule whose gate is `job.remote:<node>:<project id | ->` (`-`: threads outside a project). A key a sealed thread
// made (`sealed`) is never one a member keeps or adds here. Pure: no page, no sync.

import type { Row } from "@pill/sync";
import { lastSince } from "./since";
import "../i18n/catalogs/en/fleet";
import { t } from "../i18n/t";
import { awaySaid } from "./placesWords";

const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

/** What a remote command's standing approval names as its gate, before its machine and where it holds. */
export const REMOTE_GATE = "job.remote";
/** Where an approval holds for threads outside a project. */
export const OUTSIDE = "-";
/** The key of a thread behind a sealed wall: no approval is ever kept for it. */
export const SEALED = "sealed";

/** A remote command's key, `job.remote:<node>:<place>`, as its machine and where it holds; null for any other gate. */
export function parseRemoteGate(gate: unknown): { node: string; place: string } | null {
  const g = str(gate).trim();
  if (!g.startsWith(`${REMOTE_GATE}:`)) return null;
  const parts = g.slice(REMOTE_GATE.length + 1).split(":");
  if (parts.length !== 2) return null;
  const [node, place] = parts as [string, string];
  return node && place ? { node, place } : null;
}

/** The key an approval for `place` on machine `node` names. */
export const remoteKey = (node: string, place: string): string => `${REMOTE_GATE}:${node}:${place}`;

/** One active standing approval for remote commands, as Places lists it. */
export interface RemoteRule {
  id: string;
  node: string;
  /** A project's id, or `-` for threads outside a project. */
  place: string;
  uses: number;
  /** When it last let a command run, if it has. */
  lastUsed: number | null;
}

/** A rule as a remote command's standing approval: only an active, standing one with a remote command's key, never a sealed one. */
export function parseRemoteRule(rule: Row | null | undefined): RemoteRule | null {
  if (!rule || str(rule.state) !== "active") return null;
  const kind = (rule.kind ?? {}) as Row;
  if (str(kind.kind) !== "standing") return null;
  const key = parseRemoteGate(((kind.standing ?? {}) as Row).gate);
  if (!key || key.place === SEALED) return null;
  const last = Number(rule.last_used ?? 0);
  return { id: str(rule.id), node: key.node, place: key.place, uses: Math.max(0, Number(rule.uses ?? 0) || 0), lastUsed: last > 0 ? last : null };
}

/**
 * Whether a rule is one about remote commands, whatever its state: its gate is a remote command's key, or its words
 * carry one (an Always the record made names its key in its text). Such a rule is never shown by its own words.
 */
export function isRemoteRule(rule: Row | null | undefined): boolean {
  const kind = (rule?.kind ?? {}) as Row;
  const gate = str(((kind.standing ?? {}) as Row).gate).trim();
  return gate.startsWith(`${REMOTE_GATE}:`) || str(rule?.text).includes(`${REMOTE_GATE}:`);
}

/**
 * A remote command's standing approval as Find lists it, in plain words: its machine by name, and under it where it
 * holds (`second`), never a key or an id; and the machine whose page it opens. `machines`: the machines Places draws a page for (`isMachine`),
 * so a hit never opens a machine page that is not there. Null for one not active, a sealed thread's, one whose
 * machine is not among them (gone, or not a machine), or any other rule.
 */
export function remoteRuleHit(rule: Row, machines: readonly Row[], projects: readonly Row[]): { name: string; second: string; node: string; outside: boolean } | null {
  const r = parseRemoteRule(rule);
  if (!r) return null;
  const machine = machines.find((n) => str(n.id) === r.node);
  if (!machine) return null;
  return { name: t("fleet.remoteCommands.remoteCommands", { name: str(machine.name) || t("fleet.remoteCommands.remoteMachine") }), second: remotePlaceName(r.place, projects), node: r.node, outside: r.place === OUTSIDE };
}

/** The active standing approvals for remote commands, every machine's or one's (`node`), oldest first as the rules come. */
export function remoteRules(rules: readonly Row[], node?: string): RemoteRule[] {
  const out: RemoteRule[] = [];
  for (const r of rules) {
    const x = parseRemoteRule(r);
    if (x && (node === undefined || x.node === node)) out.push(x);
  }
  return out;
}

/** The welcome's word for a hub whose switch holds threads back too, not commands alone (`@pill/sync` `REMOTE_COMMANDS_THREADS`). */
export const REMOTE_THREADS_FEATURE = "remote_commands_threads";
let threadsToo: () => boolean = () => false;
/** Says how to ask whether the hub said so (`features.ts`, which holds its word); until it is said, it did not. */
export function remoteThreadsSaidBy(ask: () => boolean): void {
  threadsToo = ask;
}
/** Whether a machine's switch covers threads as well as commands on this hub. */
export const remoteThreads = (): boolean => threadsToo();
/** What a machine's switch, and the ask for it, allows or turns off: never threads on a hub that would not hold them back. */
export const remoteWhat = (): string => (threadsToo() ? t("fleet.remoteCommands.remoteCommandsThreads") : t("fleet.remoteCommands.remoteCommands2"));

/**
 * Whether a machine takes remote commands (and threads, `remoteThreads`), as its row says. One that says nothing is off:
 * a hub that has them on by default always says so, and one from before left the field out to say off.
 */
export const remoteCommandsOn = (n: Row | null | undefined): boolean => n?.remote_commands === true;

/** A machine's remote commands as separate facts, each drawn in a column or on a line of its own (never joined into one string). */
export interface RemoteFacts {
  on: boolean;
  /** Whether threads at other places may work there: On or Off. */
  remote: string;
  /** How many standing approvals it keeps (approvals outlive Off, so they stay countable and revocable). */
  approvals: number;
  /** The same count in words, for a line with no column name: "2 approvals", "No approvals". */
  approvalWords: string;
  online: boolean;
  /** "Online", else why it is away, as its row on Places says it ("Offline", "Updating"). */
  connection: string;
}

/** A machine's remote commands, fact by fact, as the list's columns and a machine's page say them. */
export function remoteCommandsFacts(n: Row, online: boolean, ruleCount: number, away?: string): RemoteFacts {
  const on = remoteCommandsOn(n);
  const approvals = Math.max(0, ruleCount);
  return { on, remote: on ? t("fleet.notificationsModel.on") : t("fleet.placesWords.off"), approvals, approvalWords: approvals ? t(approvals === 1 ? "fleet.remoteCommands.approvals.one" : "fleet.remoteCommands.approvals.many", { n: approvals }) : t("fleet.remoteCommands.noApprovals"), online, connection: online ? t("fleet.remoteCommands.online") : awaySaid(away) };
}

/** The row "Remote commands" on Places: on how many machines they are on, or Off. */
export function remoteCommandsSummary(nodes: readonly Row[]): string {
  const on = nodes.filter(remoteCommandsOn).length;
  return on ? t(on === 1 ? "fleet.remoteCommands.machines.one" : "fleet.remoteCommands.machines.many", { n: on }) : t("fleet.placesWords.off");
}

/** Where an approval holds, by name: a project's, "Outside projects" for `-`, never an id. */
export function remotePlaceName(place: string, projects: readonly Row[]): string {
  if (place === OUTSIDE) return t("fleet.remoteCommands.outsideProjects");
  return str(projects.find((p) => str(p.id) === place)?.name) || t("fleet.remoteCommands.removedProject");
}

/**
 * How much an approval was used, as two facts drawn apart: its runs ("3 runs", or "Unused"), and when it last ran
 * (`ago`: "2 h ago"), null when it never has. A date beside the runs is "last 13 Dec": alone, "3 runs" and "13 Dec"
 * would read as three runs on that day.
 */
export function ruleUse(uses: number, lastUsed: number | null, now: number): { runs: string; ago: string | null } {
  if (!(uses > 0)) return { runs: t("fleet.remoteCommands.unused"), ago: null };
  return { runs: t(uses === 1 ? "fleet.remoteCommands.runs.one" : "fleet.remoteCommands.runs.many", { n: String(uses) }), ago: (lastUsed && lastSince(lastUsed, now)) || null };
}

/**
 * Where an approval could still be added on a machine: each live project with none there yet, by name, then threads
 * outside a project when that has none.
 */
export function approvalOptions(projects: readonly Row[], kept: readonly RemoteRule[]): Array<{ value: string; name: string }> {
  const have = new Set(kept.map((r) => r.place));
  const live = projects.filter((p) => str(p.state) !== "archived" && str(p.id) && !have.has(str(p.id)));
  const out = live.map((p) => ({ value: str(p.id), name: str(p.name) || t("fleet.remoteCommands.untitledProject") }));
  if (!have.has(OUTSIDE)) out.push({ value: OUTSIDE, name: t("fleet.remoteCommands.outsideProjects") });
  return out;
}

/** `rule.add`'s arguments for an approval of remote commands on a machine (`node`, named `name`), where `place` says. */
export function approvalRule(node: string, name: string, place: string): Record<string, unknown> {
  const outside = place === OUTSIDE;
  return {
    scope: outside ? { kind: "workspace" } : { kind: "project", project: place },
    text: outside ? `Run remote commands on ${name} from threads outside a project without asking` : `Run remote commands on ${name} without asking`,
    kind: { kind: "standing", standing: { gate: remoteKey(node, place) } },
  };
}
