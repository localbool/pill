// A connection (an integration outside Git) as Settings says it: how it runs (a CLI, an MCP server or a reader),
// where, and how it is in plain words. Pure, so the unit tests read it with no page. The wire shapes are the
// record's (`Connection` in proto's rows.rs): `backend` tagged by `type`, `state` by `state`, `runs_on` by `on`,
// a version's `by` by `kind`. Nothing here names a tool: a backend's program or server is the row's own words.

import type { Row } from "@pill/sync";
import { plainWords } from "../shell/refusals";
import { STATUS_WORD } from "./integrations/types";
import type { StatusWord } from "./integrations/types";
import "../i18n/catalogs/en/settingsInline";
import { t } from "../i18n/t";
import { factComma } from "./commas";

const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

export type Backend = { type: "cli"; program: string; health_cmd: string[]; skill: string } | { type: "mcp"; server: string; health_tool: string } | { type: "reader" };

/** How a connection runs: its backend as the record keeps it, a reader when missing or unknown. */
export function connBackend(c: Row): Backend {
  const b = (c.backend ?? {}) as Row;
  // The probe's arguments exactly as sent: a blank one is an argument too.
  if (b.type === "cli") return { type: "cli", program: str(b.program).trim(), health_cmd: ((b.health_cmd as unknown[] | undefined) ?? []).filter((a) => typeof a === "string") as string[], skill: str(b.skill).trim() };
  if (b.type === "mcp") return { type: "mcp", server: str(b.server).trim(), health_tool: str(b.health_tool).trim() };
  return { type: "reader" };
}

const LABEL: Record<Backend["type"], string> = { get cli() { return t("settingsInline.git.cli"); }, mcp: "MCP", get reader() { return t("settingsInline.connections.reader"); } };

/** `CLI`, `MCP` or `Reader`. */
export function backendLabel(c: Row): string {
  return LABEL[connBackend(c).type];
}

/** What it runs, in a few words for its row: `CLI: <program>`, `MCP: <server>`; a reader says nothing here. */
export function backendSummary(c: Row): string {
  const b = connBackend(c);
  if (b.type === "cli") return b.program ? `CLI: ${b.program}` : t("settingsInline.git.cli");
  if (b.type === "mcp") return b.server ? `MCP: ${b.server}` : "MCP";
  return "";
}

const PLAIN = /^[A-Za-z0-9._/:=@%+,-]+$/;

/**
 * One argument as a shell would read it back, unambiguously (`shell_word` in record/src/reduce/setting.rs, what the
 * member approved in the hub's ask): as it is when it is only letters, digits and `._/:=@%+,-`; else in single quotes,
 * a `'` in it as `'\''` and a `;` as `'\;'`, so no argument reads as two. A home path (`~/bin/tool`) stays as it is
 * only as the program, the one place the node reads `~` as the home folder.
 */
export function shellWord(arg: string, isProgram = false): string {
  if (PLAIN.test(arg)) return arg;
  if (isProgram && arg.startsWith("~/") && PLAIN.test(arg.slice(2))) return arg;
  return `'${arg.replaceAll("'", "'\\''").replaceAll(";", "'\\;'")}'`;
}

/** A health probe's argv as one line a member can read exactly: each argument a shell word. */
export function formatProbe(argv: string[]): string {
  return argv.map((a, i) => shellWord(a, i === 0)).join(" ");
}

// A record id (`nod_01JQ…`) or a bare ULID: never shown.
const RAW_ID = /\b[a-z]{2,8}_[0-9A-HJKMNP-TV-Z]{20,}\b|\b[0-9A-HJKMNP-TV-Z]{26}\b/;
// The kinds the hub knows besides a machine's name (`of_kind` in hub/src/connections.rs): any machine, a Mac by any
// of its names, or a system or CPU word. A Map, so a kind such as `constructor` is never read off a prototype.
const KINDS = () => new Map<string, string>([
  ["any", t("settingsInline.projectPage.anyMachine")],
  ["mac", t("settingsInline.connections.anyMac")],
  ["macos", t("settingsInline.connections.anyMac")],
  ["darwin", t("settingsInline.connections.anyMac")],
  ["osx", t("settingsInline.connections.anyMac")],
  ["linux", t("settingsInline.connections.anyLinuxMachine")],
  ["windows", t("settingsInline.connections.anyWindowsMachine")],
]);

/** Where it runs, by name: its machine's (`nodes` are the synced node rows), or the kind of machine any of which will do. */
export function runsOnLabel(c: Row, nodes: Row[]): string {
  const r = (((c.reader ?? {}) as Row).runs_on ?? {}) as Row;
  if (str(r.on) === "node") return str(nodes.find((n) => str(n.id) === str(r.node))?.name) || t("settingsInline.connections.machine");
  const kind = str(r.kind).trim();
  // "node" is the record's word for any machine, never a kind to name (the glossary: Machine, never Node).
  if (!kind || /^(node|machine)s?$/i.test(kind)) return t("settingsInline.projectPage.anyMachine");
  const known = KINDS().get(kind.toLowerCase());
  if (known) return known;
  // The hub also takes a machine's own name as its kind.
  const named = nodes.find((n) => !n.revoked && str(n.name).trim().toLowerCase() === kind.toLowerCase());
  if (named) return str(named.name);
  return RAW_ID.test(kind) ? t("settingsInline.connections.machine") : t("settingsInline.connections.anyMachine", { kind });
}

/** Its state's name (`test`, `ok`, `failing`, `sign_in`, `broken`), from the record's tagged state. */
export function stateKind(c: Row): string {
  const s = (c.state ?? "") as Row | string;
  return typeof s === "string" ? s : str(s.state ?? s.kind);
}

/**
 * Waiting for the member: a CLI's own health probe a thread wrote (its latest version is a thread's), in test. The hub
 * never runs such a probe on a thread's word alone (`checkable` in hub/src/connections.rs): testing it again would do
 * nothing; the member approves it, which writes it again as theirs.
 */
export function waitingApproval(c: Row): boolean {
  if (stateKind(c) !== "test") return false;
  const b = connBackend(c);
  if (!(b.type === "cli" && b.health_cmd.length > 0)) return false;
  const versions = (((c.reader ?? {}) as Row).versions as Row[] | undefined) ?? [];
  const by = (versions.at(-1)?.by ?? null) as Row | null;
  return by?.kind === "thread";
}

// Why a check was not ok, as the hub and the node say it (hub/src/connections.rs, node/src/connections.rs: a closed
// set), in a member's words. A probe's own failure says nothing more: what the tool printed (its exit code, its
// output, an HTTP status) is never shown, so it falls back to the state's own line.
const SAID = (): ReadonlyArray<readonly [RegExp, string]> => [
  // A probe that ran and failed: what follows is the tool's own output, so first, and nothing of it is said.
  [/health probe (exited with|was stopped by a signal|could not)/i, ""],
  // An MCP server (node): its own words follow its name.
  [/^MCP server '.*' runs .*, which is not installed/i, t("settingsInline.connections.mcpServersProgramIsntInstalled")],
  [/^MCP server '.*' is not configured or enabled/i, t("settingsInline.connections.mcpServerIsntSetUp")],
  [/^MCP server '.*' does not expose tool/i, t("settingsInline.connections.mcpServerDoesntOfferHealth")],
  [/^MCP server '.*' (cannot be started|could not start)/i, t("settingsInline.connections.mcpServerCouldntStart")],
  [/^MCP server '.*' asks to be signed in/i, t("settingsInline.deviceConnections.signAgain")],
  [/^MCP server '.*' did not answer within/i, t("settingsInline.oauthCapture.timedOut")],
  [/^MCP server '/i, t("settingsInline.connections.mcpServerDidntAnswer")],
  // The hub.
  [/no longer paired/i, t("settingsInline.connections.machineNoLongerPaired")],
  [/node is revoked/i, t("settingsInline.connections.machineWasRemoved")],
  [/does not serve this connection'?s reach/i, t("settingsInline.connections.machineDoesntServeWhereUsed")],
  // The node: a reader, a CLI.
  [/reader checks are not supported/i, t("settingsInline.connections.checksArentAvailableReadersYet")],
  [/health probe must run the declared program/i, t("settingsInline.connections.healthCheckMustRunProgram")],
  [/is not installed on this machine/i, t("settingsInline.connections.notInstalledMachine")],
  [/timed? ?out/i, t("settingsInline.oauthCapture.timedOut")],
];
// What is never shown as it is: an exit code, an HTTP status, code, or an id.
const RAW = /exited with|\bHTTP\s?\d{3}\b|[`{}<>[\]]|\b[a-z]{2,8}_[0-9A-HJKMNP-TV-Z]{20,}\b/i;

/** Why its last check was not ok, plainly; empty when there is nothing plain to say. */
export function connReason(c: Row): string {
  const r = str(c.last_reason).trim();
  if (!r) return "";
  for (const [re, words] of SAID()) if (re.test(r)) return words;
  if (RAW.test(r)) return "";
  return plainWords(r, "");
}

/** What a member can do about it: test it now, or approve the check a thread wrote. */
export type ConnAct = { kind: "test" | "approve"; label: string; aria: string };

/** The command an action sends, and its arguments. */
export function actCommand(act: ConnAct, connection: string): [string, Record<string, unknown>] {
  // Approving writes the connection again as the member, unchanged: a new version the hub checks at once.
  return [act.kind === "approve" ? "connection.update" : "connection.test", { connection }];
}

export interface ConnHealth {
  /** One of the three states every integration says: Connected, Needs attention, Disconnected. */
  word: StatusWord;
  /** Why it is not connected ("Waiting for approval", "In test", "Timed out"); empty when all is well. */
  line: string;
  bad?: boolean;
  /** The action offered beside its line (Try now, Test now, Approve check). */
  fix?: ConnAct;
  /** Testing it on its page, when no fix stands for it. */
  test?: ConnAct;
  /** Approving the check a thread wrote: on its page alone, beside the check it approves, never on its row. */
  approve?: ConnAct;
  /** Not ready for agents yet (In test, or a state this client does not know): never counted as connected. */
  notYet?: boolean;
}

const hhmm = (at: number) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/**
 * A connection's health in words: its word, the line under it, and what it offers. A reader is offered nothing: the
 * hub checks only CLIs and MCP servers, and a reader's check comes with reading through it, so testing one would only
 * hold its routines back.
 */
export function connHealth(c: Row): ConnHealth {
  const h = health(c);
  // Only what it offers: no key left standing for an action it does not.
  for (const k of ["fix", "test", "approve", "bad", "notYet"] as const) if (h[k] === undefined) delete h[k];
  return h;
}

function health(c: Row): ConnHealth {
  const name = str(c.name);
  const kind = stateKind(c);
  const reader = connBackend(c).type === "reader";
  const raw = str(c.last_reason).trim();
  const why = connReason(c);
  const act = (a: ConnAct) => (reader ? undefined : a);
  const testNow = act({ kind: "test", label: t("settingsInline.connections.testNow"), aria: t("settingsInline.connections.testNow2", { name }) });
  const tryNow = act({ kind: "test", label: t("settingsInline.connections.tryNow"), aria: t("settingsInline.connections.tryNow2", { name }) });
  if (kind === "test") {
    if (waitingApproval(c)) return { word: STATUS_WORD.disconnected, line: t("settingsInline.nodeSignIn.waitingApproval"), notYet: true, approve: { kind: "approve", label: t("settingsInline.connections.approveCheck"), aria: t("settingsInline.connections.approveCheck2", { name }) } };
    return { word: STATUS_WORD.disconnected, line: t("settingsInline.connections.test"), notYet: true, test: act({ kind: "test", label: t("settingsInline.connections.testAgain"), aria: t("settingsInline.connections.testAgain2", { name }) }) };
  }
  if (kind === "sign_in") return { word: STATUS_WORD.attention, line: why || t("settingsInline.deviceConnections.signAgain"), bad: true, fix: testNow };
  if (kind === "failing") {
    const s = c.state as Row | string;
    const since = typeof s === "string" ? 0 : Number(s.since ?? 0);
    return { word: STATUS_WORD.attention, line: why || (raw ? t("settingsInline.connections.healthCheckFailed") : since ? t("settingsInline.connections.notAnsweringSince", { hhmm: hhmm(since) }) : t("settingsInline.catalog.notAnswering")), bad: true, fix: tryNow };
  }
  if (kind === "broken") return { word: STATUS_WORD.attention, line: why || (raw ? t("settingsInline.connections.healthCheckFailed") : t("settingsInline.connections.broken")), bad: true, fix: tryNow };
  if (kind === "ok") return { word: STATUS_WORD.connected, line: "", test: testNow };
  // A state this client does not know yet: never said to be connected.
  return { word: STATUS_WORD.disconnected, line: t("settingsInline.connections.test"), notYet: true };
}

/** What a connection reads, as it declares it. */
export function connReads(c: Row): string {
  return (((c.declares ?? {}) as Row).reads as Row[] | undefined)?.map((r) => str(r.what)).filter(Boolean).join(factComma()) ?? "";
}

/**
 * A thing it reads, as the middle of a sentence ("Reads alerts"): its first letter lowered where its first word is a
 * plain capitalised word ("Alerts", "Direct messages…"); a name or an acronym ("GitHub issues", "PRs", "CI") is kept.
 */
export function midSentence(what: string): string {
  const first = /^\S+/.exec(what)?.[0] ?? "";
  return /^\p{Lu}[\p{Ll}\p{N}'’-]*$/u.test(first) && first.length > 1 ? what.charAt(0).toLowerCase() + what.slice(1) : what;
}

/** Its row's line: what needs saying, else its summary, what it runs, or what it reads. */
export function connMeta(c: Row): string | undefined {
  const reads = (((c.declares ?? {}) as Row).reads as Row[] | undefined)?.map((r) => midSentence(str(r.what))).filter(Boolean).join(factComma()) ?? "";
  return connHealth(c).line || str(c.summary).trim() || backendSummary(c) || (reads ? t("settingsInline.connections.reads", { reads }) : undefined);
}

// ---------------------------------------------------------------- when to use it

/** The most a connection's words on when to use it may hold, in characters (`USE_WHEN_MAX` in record's routine.rs). */
export const USE_WHEN_MAX = 500;

// A line break of any kind (Office's vertical tab and form feed too), with the spaces and tabs around it: the record
// keeps these words on one line.
const BREAK = /[ \t]*(?:\r\n|[\r\n\u000b\u000c\u0085\u2028\u2029])+[ \t]*/g;
// What the record refuses besides (`is_unsafe` in record's routine.rs): any other control character (C0, DEL, C1),
// a bidi mark, line and paragraph separators, and the shared invisible set (`pill_proto::is_invisible`: every format
// control and default-ignorable, so a soft hyphen, zero-width spaces and joiners, variation selectors, fillers,
// interlinear annotation and hieroglyph format marks, tags, a byte-order mark, and the prepended number marks).
// Dropping one changes nothing a member reads but those few marks; held 1:1 by `integrations-ui.test.mjs`.
const UNSAFE =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u0600-\u0605\u061c\u06dd\u070f\u0890\u0891\u08e2\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\u{110bd}\u{110cd}\u{13430}-\u{1343f}\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0000}-\u{e0fff}]/gu;

/**
 * Words on when to use it as the record takes them, while typed or pasted: each run of line breaks (and the spaces
 * around it) one space, a tab a space, and every other character the record refuses dropped: it shows as nothing.
 * Nothing else moves, so the spaces typed between words are left as they are.
 */
export function cleanUseWhen(raw: string): string {
  return raw.replace(BREAK, " ").replaceAll("\t", " ").replace(UNSAFE, "");
}

/** The words as the record keeps them: one line, trimmed. Empty clears them. */
export function useWhenValue(raw: string): string {
  return cleanUseWhen(raw).trim();
}

/** How many characters the record counts in them (Rust's `chars().count()`): an emoji is one, not two. */
export function useWhenLength(raw: string): number {
  return Array.from(useWhenValue(raw)).length;
}

// A record id the hub names in parentheses: dropped before the rest is read.
const RAW_ID_IN_PARENS = /\s*\([a-z]+_[0-9A-Za-z]{10,}\)/g;

/**
 * Why the hub refused them, in a member's words: never the field's name or its code. Only a refusal of these words
 * (the hub names `use_when`) is said as one; another (a check of the connection's other fields) is said plainly.
 */
export function useWhenRefusal(reason: string): string {
  const r = str(reason).replace(RAW_ID_IN_PARENS, "");
  if (/use_when/.test(r)) {
    if (/at most \d+ characters/i.test(r)) return t("settingsInline.connections.keepCharacters", { useWhenMax: USE_WHEN_MAX });
    if (/one line|control characters/i.test(r)) return t("settingsInline.connections.usePlainTextOneLine");
  }
  return plainWords(r, t("settingsInline.settings.notSaved")) || t("settingsInline.settings.notSaved");
}
