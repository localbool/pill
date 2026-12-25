// The record's own asks (Asks v2, slice 3c): a pinned wiki page's change, an integration, an outcome, a routine, a
// rule or a role, a command, a project's memory, a message going out. Each carries what it would do as review blocks
// on its part; drawn, they stand for the words the part always had. Its main button says what a yes does, and a
// quiet word says what it is about. Never an id, never the record's own names.

import type { Row } from "@pill/sync";
import { remoteWhat } from "../settings/remoteCommands";
import { accessAskLabel, isFolderAccess } from "../settings/folderAccess";

const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const isObj = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);

/** Said where the record cut a block's text to fit (`native_ask_blocks::TRUNCATED`). */
export const TRUNCATED = "… (truncated)";

/** Whether any of a part's blocks was cut to fit: then they never stand for its words, drawn whole beside them. */
export function hasTruncated(part: Row | null | undefined): boolean {
  return Array.isArray(part?.blocks) && JSON.stringify(part!.blocks).includes(TRUNCATED);
}

/**
 * Whether a part's blocks stand for its plain words: only on an ask the record raised itself, whose blocks it built
 * from those words, and only when none was cut. An agent's blocks never hide what its ask says; the record's never
 * hide what lies past a cut.
 */
export function nativeStructured(ask: Row | null | undefined, part: Row | null | undefined): boolean {
  return Boolean(ask?.record_raised) && Array.isArray(part?.blocks) && (part!.blocks as unknown[]).length > 0 && !hasTruncated(part);
}

/** The command a change part carries for the member's yes, as the record writes it: its name and its arguments. */
export function commandOf(part: Row): { name: string; args: Row } | null {
  const spec = isObj(part.spec) ? part.spec : {};
  // `of` as the record writes it: tagged by its `kind` (`{kind: "setting", command: {name, args}}`).
  const of = isObj(spec.of) ? spec.of : null;
  const command = of && str(of.kind) === "setting" && isObj(of.command) ? of.command : null;
  return command ? { name: str(command.name), args: isObj(command.args) ? command.args : {} } : null;
}

/**
 * A job's change said as plain words (`job.start`: the command, then where it runs, line by line), split into the
 * command, to be set as code, and the lines after it. Null for any other change, or words that do not open with it.
 */
export function jobCommandWords(part: Row, words: string): { command: string; rest: string } | null {
  const c = commandOf(part);
  if (c?.name !== "job.start") return null;
  const command = str(c.args.command).trim();
  if (!command || !words.startsWith(command)) return null;
  return { command, rest: words.slice(command.length).replace(/^\n/, "") };
}

/** What a rule's or a role's change asks: a bundle's parts each say which they are. */
const QUESTIONS: Record<string, string> = {
  "rule.add": "Add this rule?",
  "rule.edit": "Update this rule?",
  "rule.remove": "Remove this rule?",
  "role.create": "Create this role?",
  "role.update": "Update this role?",
  "role.remove": "Remove this role?",
};

/**
 * The question a record's own change asks, where its command says it better than "Make this change?": a remote
 * command to run, a machine's remote commands (and threads, where the hub holds those back too, `remoteWhat`) to allow
 * or turn off, a rule or a role to add, change or remove, the folders agents
 * may use. Null for any other change.
 */
export function changeQuestion(part: Row): string | null {
  const c = commandOf(part);
  if (c?.name === "job.start") return "Run this command?";
  if (c?.name === "node.remote_commands_configure") return `${c.args.enabled === false ? "Turn off" : "Allow"} ${remoteWhat()}?`;
  if (c && isFolderAccess(c.name)) return "Change folder access?";
  return QUESTIONS[c?.name ?? ""] ?? null;
}

/** What the record's own change is about: its kind, by the command it carries. */
function changeKind(part: Row): string | null {
  const spec = isObj(part.spec) ? part.spec : {};
  const of = isObj(spec.of) ? spec.of : null;
  if (!of) return null;
  const kind = str(of.kind);
  if (kind === "outcome" || kind === "routine" || kind === "memory" || kind === "project_setup") return kind;
  return commandOf(part)?.name ?? null;
}

const LABELS: Record<string, string> = {
  "wiki.write": "Update wiki",
  "connection.make": "Create integration",
  "connection.update": "Update integration",
  "routine.create": "Create routine",
  "routine.update": "Update routine",
  "rule.add": "Add rule",
  "rule.edit": "Update rule",
  "rule.remove": "Remove rule",
  "role.create": "Create role",
  "role.update": "Update role",
  "role.remove": "Remove role",
  "playbook.create": "Save playbook",
  "playbook.update": "Save playbook",
  "job.start": "Run command",
  outcome: "Create outcome",
  routine: "Create routine",
  "project.create": "Create project",
  project_setup: "Create project",
};

/** What the main button of a part says: what a yes does, else `fallback` ("Make it", "Approve"). */
export function primaryLabel(part: Row, fallback: string): string {
  const spec = isObj(part.spec) ? part.spec : {};
  if (str(spec.kind) === "approve") {
    const action = str(spec.action);
    if (action.startsWith("channel.send:")) {
      const does = str(spec.does);
      if (does.startsWith("React")) return "Send reaction";
      if (does.startsWith("Change the message")) return "Send the change";
      return "Send message";
    }
    if (action === "Run it once more") return "Run once more";
    return fallback;
  }
  if (str(spec.kind) !== "change") return fallback;
  const kind = changeKind(part);
  if (!kind) return fallback;
  if (kind === "memory") {
    return (spec.of as Row).on ? "Turn memory on" : "Turn memory off";
  }
  if (kind === "wiki.pin") return commandOf(part)?.args.pinned === false ? "Unpin wiki doc" : "Pin wiki doc";
  // Its title and question say what is allowed or turned off (`changeQuestion`): the button is the verb alone, so it
  // keeps one line beside Not now on a phone, and an Inbox row never says its title twice.
  if (kind === "node.remote_commands_configure") return commandOf(part)?.args.enabled === false ? "Turn off" : "Allow";
  if (isFolderAccess(kind)) return accessAskLabel(commandOf(part)?.args);
  return LABELS[kind] ?? fallback;
}

const CATEGORIES: Array<[RegExp, string]> = [
  [/^wiki\./, "Wiki"],
  [/^connection\./, "Integration"],
  [/^(routine\.|routine$)/, "Routine"],
  [/^outcome$/, "Outcome"],
  [/^rule\./, "Rule"],
  [/^role\./, "Role"],
  [/^playbook\./, "Playbook"],
  [/^job\./, "Command"],
  [/^(workspace|node|project)\.set_folder_access$/, "Folder access"],
  [/^node\./, "Machine"],
  [/^memory$/, "Memory"],
  [/^(project\.create|project_setup)$/, "Project"],
];

const category = (kind: string): string => CATEGORIES.find(([re]) => re.test(kind))?.[1] ?? "Setting";

/** A quiet word for what one of the record's own asks is about: none for any other ask. */
export function categoryOf(ask: Row): string | null {
  if (!ask.record_raised) return null;
  const parts = (ask.parts as Row[] | undefined) ?? [];
  for (const part of parts) {
    const spec = isObj(part.spec) ? part.spec : {};
    if (str(spec.kind) === "approve" && str(spec.action).startsWith("channel.send:")) return "Message";
    if (str(spec.kind) === "approve" && str(spec.action) === "Run it once more") return "Task";
    if (str(spec.kind) === "connect") return "Account";
    // The record's own choices: which integration a thread uses; a held routine kept held or turned off.
    if (str(spec.kind) === "choice" && str(part.id) === "which") return "Integration";
    if (str(spec.kind) === "choice") {
      const ids = ((spec.options as Row[] | undefined) ?? []).map((o) => str(o.id)).sort().join(",");
      if (ids === "off,wait") return "Routine";
    }
    const kind = changeKind(part);
    if (!kind) continue;
    // A bundle of several kinds (a rule and the role that keeps it) is about none of them alone.
    const all = new Set(parts.map(changeKind).filter((k) => k !== null).map(category));
    return all.size > 1 ? "Settings" : category(kind);
  }
  return null;
}
