// A thread's ask to add one of the member's own plugins in test, or to approve one: in the Inbox, on its own screen and on
// its card in the thread. As Settings' Approve draws it (`settings/integrations/PluginDetail.tsx`): the few facts that
// decide it (its kind, where it runs, what it can do, whether other machines may use it, and what the agent says of where
// it came from), then "Technical details", shut each time it is drawn (the owner's word, dec_01MARMZEKBJNMQAG8GJRKD6G7T):
// Settings' own groups, in its order, drawn with its own pieces (`PluginRuns.tsx`). It stands for "Full change": one line
// to open, never two.
//
// What it says is the record's (`plain.rs`, `plugin_facts`), read as the thread asked and pinned: his yes holds for that
// file alone, so nothing of it is read again here. But for one thing: how the plugin's machine stands is said live while the
// ask is open, in Settings' words, as an ask may wait a day and its machine be off by then.
//
// The record writes a fact's value a line each, by whose words it is: what the manifest writes is set in by two spaces,
// what the lines under it belong to ends in a colon, a tool called starts "Calls", and the rest is the hub's own words. A
// manifest's text is always on one line, set in, so none of it is drawn as the hub's. Where a value is too long for the
// ask's blocks, the ask's words hold it whole, written the same way: it is drawn from there, in its place. A trigger's and
// a step's own arguments alone are written, its program once (an ask grows no faster than its manifest): each is drawn as
// the whole command it runs, as Settings has it (`inFull`).

import { Show, createMemo } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { Facts } from "../kit";
import type { Fact } from "../kit";
import { useCatalog, useMachines } from "../settings/integrations/api";
import { pluginShut } from "../settings/integrations/pluginMachine";
import { DetailGroups, DetailsFold, Lines, SETUP_HELP, called, code, hashed, named, otherMachinesFact, otherMachinesSays, portLine, setting, slashed, spaced, worded } from "../settings/integrations/PluginRuns";
import type { DetailGroup, Line } from "../settings/integrations/PluginRuns";
import type { ShutWhy } from "../settings/integrations/Detail";
import { splitFields } from "./fields";
import { TRUNCATED, commandOf, hasTruncated, pluginAsked } from "./native";
import "../design/integrations.css";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/asks";

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const rowsOf = (v: unknown): Row[] => (Array.isArray(v) ? (v.filter((b) => b && typeof b === "object") as Row[]) : []);

/**
 * One fact as the record writes it: its label, its value a line each, and what is said under it. `asIs`: from words that
 * do not say whose each line is, so each is drawn as code, just as it stands.
 */
export type SaidFact = { k: string; lines: string[]; help: string; asIs?: true };
/** Some of the technical details, under Settings' name for them. */
export type SaidGroup = { name: string; facts: SaidFact[] };

/**
 * What a plugin's ask says: the facts that decide it, then its technical details. `older`: the blocks of a hub from
 * before the groups, drawn as they are, folded away all the same, over the groups.
 */
export type PluginSaid = { shown: SaidFact[]; groups: SaidGroup[]; older: Row[] };

const itemsOf = (b: Row | undefined): SaidFact[] => rowsOf(b?.items).map((i) => ({ k: str(i.label), lines: str(i.value).split("\n"), help: str(i.note) }));

/** What an ask's words call a fact, where that is not its label on the ask (`PluginFact::worded`). */
export const WORDED: Record<string, string> = {
  From: "From (according to the agent)",
  "Written by": "Written by (according to the agent)",
  Steps: "Sign in and checks",
  Addresses: "Sign in addresses",
  Parameters: "Sign in parameters",
  Scopes: "Sign in scopes",
  Client: "Sign in client",
  "Read-only limits": "Read only limits",
};

/** The space the ask's words write as an escape where a value would read as a field of its own (`plugin_words`): "; Label: ". */
const HELD = /;\\u\{20\}(?=[A-Z][A-Za-z0-9 '()]{0,39}: )/g;

/** A fact, whole: as its block says it, or from the ask's words where it was cut there; none where they do not go on as it began. */
function whole(f: SaidFact, words: ReadonlyArray<[string, string]>): SaidFact | null {
  const value = f.lines.join("\n");
  if (!value.endsWith(TRUNCATED)) return f;
  const kept = value.slice(0, -TRUNCATED.length).trimEnd();
  const said = words.find(([k]) => k === (WORDED[f.k] ?? f.k))?.[1] ?? "";
  // The block writes that space as it is; else a manifest that writes the escape itself.
  const all = [said.replace(HELD, "; "), said].find((v) => v !== "" && v.startsWith(kept));
  return all === undefined ? null : { ...f, lines: all.split("\n") };
}

/** What the record says under arguments it wrote alone, the program they are added to said once, as Command. */
const ADDED = "with these arguments added";
/** The most characters the commands of one fact are written whole in: past it each keeps its arguments, and that note. */
const FULL_MOST = 65_536;

/** A trigger's or a step's commands, each whole: the program (`run`, as its fact holds it), then what is its own. */
export function inFull(f: SaidFact, run: string | undefined): SaidFact {
  if (!run || !f.help.includes(ADDED) || f.lines.at(-1) === TRUNCATED || run.length * f.lines.length > FULL_MOST) return f;
  const by = f.lines.map((line) => saidLine(f.k, line).by);
  const lines = f.lines.flatMap((line, i) => {
    if (by[i] === "manifest") return [`${run} ${line.slice(2)}`];
    // One with nothing of its own runs the program as it is.
    return by[i] === "head" && (by[i + 1] ?? "head") === "head" ? [line, run] : [line];
  });
  return { ...f, lines, help: f.k === "Steps" ? SETUP_HELP() : "" };
}

/** The ask's words as they are, but for what stands unfolded already: for blocks cut in a way those words do not fill in. */
function everything(after: string, shown: readonly SaidFact[]): SaidGroup {
  const stands = (k: string, v: string) => shown.some((f) => (k === f.k || k.startsWith(`${f.k} (`)) && v === f.lines.join("\n"));
  const said: Array<[string, string]> = splitFields(after) ?? [[t("asks.fullChange"), after]];
  return { name: t("asks.plugin.all"), facts: said.filter(([k, v]) => !stands(k, v)).map(([k, v]): SaidFact => ({ k, lines: v.split("\n"), help: "", asIs: true })) };
}

/**
 * A plugin's ask as its part's blocks say it, and nothing past a cut hidden: a value cut to fit is read whole from the
 * ask's words, in its place; where it cannot be (a hub from before the groups), all those words stand under the blocks.
 */
export function pluginSaid(part: Row): PluginSaid {
  const after = str((part.spec as Row | undefined)?.after);
  const cut = hasTruncated(part);
  const blocks = rowsOf(part.blocks);
  const first = blocks[0]?.kind === "meta" && !str(blocks[0].title) ? blocks[0] : undefined;
  const rest = first ? blocks.slice(1) : blocks;
  if (!rest.every((b) => b.kind === "meta" && str(b.title))) {
    const shown = itemsOf(first);
    return { shown, groups: cut ? [everything(after, shown)] : [], older: rest };
  }
  const words = cut ? (splitFields(after, true) ?? []) : [];
  let lost = false;
  const read = (b: Row | undefined): SaidFact[] =>
    itemsOf(b).map((f) => {
      const all = whole(f, words);
      lost ||= !all;
      return all ?? f;
    });
  const shown = read(first);
  const held = rest.map((b) => ({ name: str(b.title), facts: read(b) }));
  const command = held.flatMap((g) => g.facts).find((f) => f.k === "Command")?.lines;
  const run = command?.length === 1 && command[0]!.startsWith("  ") ? command[0] : undefined;
  const groups = held.map((g) => ({ ...g, facts: g.facts.map((f) => inFull(f, run)) }));
  return { shown, groups: lost ? [...groups, everything(after, shown)] : groups, older: [] };
}

/** A line of a value, by whose words it is. */
export type SaidLine = { by: "hub" | "head" | "manifest" | "call"; text: string };

/** The facts whose lines may stand under what they belong to: in any other, a colon at the end is the text's own. */
export const HEADED: ReadonlySet<string> = new Set(["Address", "Variables for each way in", "Installs", "Triggers", "Steps", "Addresses", "Parameters", "Scopes", "Client", "Redirect URI", "Read-only limits", "Accepts tokens for"]);

/** Reads one line of a fact's value. A tool is called only by a trigger or a step: anywhere else the words are the hub's. */
export function saidLine(k: string, line: string): SaidLine {
  if (line.startsWith("  ")) return { by: "manifest", text: line.slice(2) };
  if (HEADED.has(k) && line.endsWith(":")) return { by: "head", text: line.slice(0, -1) };
  if ((k === "Triggers" || k === "Steps") && line.startsWith("Calls ")) return { by: "call", text: line.slice(6) };
  return { by: "hub", text: line };
}

/** An extra port's line in its parts (`egress_port_line`): the port or its field, what fills it in, how it is held. */
export function portOf(line: string): { port: string; from?: string; held: string } | null {
  const m = /^(\S+) (?:\(([^)]*)\) )?(\S.*)$/.exec(line);
  return m ? { port: m[1]!, ...(m[2] ? { from: m[2] } : {}), held: m[3]! } : null;
}

/**
 * What the manifest writes, broken where Settings breaks it: a variable after its `=`, an address after a slash, a command
 * at its spaces, a checksum between eights.
 */
function written(k: string, text: string): JSX.Element {
  if (k.startsWith("Variables") || k === "Parameters") return setting(text);
  if (k === "Command" || k === "Triggers" || k === "Steps") return worded(text.split(" "));
  if (k === "Checksum") return hashed(text);
  // Scopes, or what fills a setup field in: words, each whole.
  if (k === "Scopes" || k === "Address" || k === "Addresses" || k === "Client" || k === "Redirect URI") return text.includes(" ") ? spaced(text.split(" "), slashed) : slashed(text);
  return text.includes("/") ? slashed(text) : code(text);
}

/** A fact as Settings' details draw it. */
export function detailFact(f: SaidFact): Fact {
  if (f.asIs) return { k: f.k, v: <Lines lines={f.lines.map(code)} />, long: true };
  const lines = f.lines.map((l) => saidLine(f.k, l));
  const help = f.help ? { help: f.help } : {};
  const said = lines.every((l) => l.by === "hub");
  // The hub's own word for it, on its label's line: its machine, whether others may use it.
  if (said && lines.length === 1 && f.k !== "Installs" && f.k !== "Extra ports") return { k: f.k, v: lines[0]!.text, ...help };
  if (f.k === "Helper programs" && lines.every((l) => l.by === "manifest")) return { k: f.k, v: spaced(lines.map((l) => l.text), code), long: true, ...help };
  const draw = (l: SaidLine): Line[] => {
    if (l.by === "head") return named(l.text);
    if (l.by === "manifest") return [written(f.k, l.text)];
    if (l.by === "call") return [called(l.text.split(" "))];
    const port = f.k === "Extra ports" ? portOf(l.text) : null;
    return [port ? portLine(port) : l.text];
  };
  return { k: f.k, v: <Lines lines={lines.flatMap(draw)} />, long: true, ...help };
}

/** The labels that say whether other machines may use it: among the facts that decide it, and in the details. */
const OTHERS = "Other machines";
const ACCESS = "Access";
/** The record's own words, in English whatever the app speaks: that no other machine may use it, and that it reaches no network. */
const CANNOT = "Cannot use it";
const OFFLINE = "None";

/**
 * How the plugin runs, as far as its machine's gate asks (`pluginShut`), read from the record's words for it: none for a
 * hosted server, which runs on none, a plugin that lets no other machine in at all, nor where the words are not ones it
 * is known by.
 */
export function gateOf(said: PluginSaid): { mode: "cli" | "stdio_mcp"; offline: boolean } | null {
  const of = (facts: readonly SaidFact[], k: string) => facts.find((f) => f.k === k)?.lines.join("\n");
  const others = of(said.shown, OTHERS);
  if (others === undefined || others === CANNOT || of(said.groups.flatMap((g) => g.facts), "Address") !== undefined) return null;
  const kind = of(said.shown, "Kind");
  const mode = kind === "Command-line tool" ? "cli" : kind === "MCP server" ? "stdio_mcp" : null;
  if (!mode) return null;
  return { mode, offline: of(said.groups.find((g) => g.name === OTHERS)?.facts ?? [], "Network") === OFFLINE };
}

/**
 * Whether other machines may use it, as its machine stands (`shut`): that in place of what a yes would do, and what of it
 * is not sandboxed after it, in the record's own words (its second line), as Settings says it. On a machine that is gone
 * nothing runs, sandboxed or not.
 */
export function othersFact(f: SaidFact, shut: { why: ShutWhy; says: ReturnType<typeof otherMachinesSays> }): Fact {
  const also = shut.why === "gone" ? undefined : f.lines[1];
  return otherMachinesFact(f.k, { ...shut.says, ...(also ? { also } : {}) });
}

/** `older`: draws the blocks of a hub from before the groups, folded away. */
export function PluginAsk(props: { part: Row; live: boolean; older: (blocks: Row[]) => JSX.Element }): JSX.Element {
  const machines = useMachines();
  // The catalog says what each machine can do. Asked for here, as an ask may be the first screen opened (a notice's, its
  // thread's): nothing else on it reads the catalog, and "Not known yet" would stand for good.
  useCatalog();
  const said = createMemo(() => pluginSaid(props.part));
  /** Why its machine lets no other in, whatever he answers: said in place of what a yes would do, while he may still answer. */
  const shut = createMemo((): Parameters<typeof othersFact>[1] | null => {
    const gate = props.live ? gateOf(said()) : null;
    const node = str(commandOf(props.part)?.args.node);
    const on = said().shown.find((f) => f.k === "Runs on")?.lines[0];
    if (!gate || !node || !on) return null;
    const runs = { mode: gate.mode, offline: gate.offline } as Parameters<typeof pluginShut>[0]["runs"];
    const why = pluginShut({ runs }, node, machines(), machines.loaded());
    return why ? { why, says: otherMachinesSays(pluginAsked(props.part) === "add" ? "test" : "on", on, { mode: gate.mode, local_host_only: false }, why) } : null;
  });
  const standing = (f: SaidFact): Fact => {
    const now = (f.k === OTHERS || f.k === ACCESS) && !f.asIs ? shut() : null;
    return now ? othersFact(f, now) : detailFact(f);
  };
  // Each beside its label, however long: they are read down one edge.
  const facts = createMemo(() => said().shown.map((f): Fact => ({ ...standing(f), long: false })));
  const groups = createMemo((): DetailGroup[] => said().groups.map((g) => ({ name: g.name, facts: g.facts.map(standing) })));
  return (
    <div class="rbk-plg">
      <Show when={facts().length}>
        <Facts label={t("asks.plugin.name")} facts={facts()} />
      </Show>
      <Show when={groups().length || said().older.length}>
        <DetailsFold>
          <Show when={said().older.length}>{props.older(said().older)}</Show>
          <DetailGroups groups={groups()} />
        </DetailsFold>
      </Show>
    </div>
  );
}
