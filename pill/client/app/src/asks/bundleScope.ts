// Where each change of a bundle of proposed settings is (`settings.propose`, which may span projects and the workspace):
// read from what the change's command names, else from the rule or role it is about, else from the hub's own header line
// for it ("Change the role gate-auditor in Books: model"). From that, how the ask is reviewed: its changes in groups, the
// workspace's first, then each project's in the order first named, numbered from 1 as they are read down the page, so the
// index, the page and the answer bar all call one the same (what is sent stays in the order asked); and a name for each
// that says what it changes, and tells thirteen roles of one name apart. A place not known is said as not known, never
// guessed, and never makes an ask one of several places: its change then says the hub's own line for it.
//
// Pure, so the units read it without a page.

import type { Row } from "@pill/sync";
import { modelAnswerWords, pickOf, roleModelOf } from "./askEdits";
import { changeQuestion, commandOf } from "./native";
import { bundleLead } from "./proposalFacts";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/asks";
import { joinFacts, joinList, labelled } from "../i18n/join";

const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const isObj = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);

/** Where a change is: the workspace, a project, or not known here. `key` is one per place. */
export type Scope = { key: string; kind: "workspace" | "project" | "unknown"; id: string; name: string };

/** What the page has read: the rules and roles changed, by id, and the projects by name. */
export interface Look {
  role: (id: string) => Row | null | undefined;
  rule: (id: string) => Row | null | undefined;
  projects: readonly Row[];
}

/** One change as it is reviewed: its part, and its number down the page, from 1. */
export type Numbered = { part: Row; n: number };
export type ScopeGroup = { key: string; scope: Scope; parts: Numbered[] };

export interface Bundle {
  groups: ScopeGroup[];
  /** Its changes are in more than one place known: each says where it is, the ask's own project too. */
  crossScope: boolean;
  scopes: ReadonlyMap<string, Scope>;
  /** Its changes as the page lays them out: by place over several, else in the order asked. */
  laidOut: readonly Row[];
  changes: number;
  projects: number;
}

export const WORKSPACE: Scope = { key: "workspace", kind: "workspace", id: "", name: "Workspace" };
/** A place's name as a page says it: a project's own; the workspace and the rest in the app's words (`name` is matched against the hub's). */
export const scopeShown = (s: Scope): string => (s.kind === "workspace" ? t("asks.workspace") : s.kind === "unknown" ? t("asks.otherChanges") : s.name);
const UNKNOWN: Scope = { key: "unknown", kind: "unknown", id: "", name: "Other changes" };

/** What a bundle may hold (`command.rs` `ProposedChange`), as its parts carry it. */
const BUNDLED = new Set(["setting", "outcome", "routine", "memory"]);

const ofPart = (part: Row): Row => {
  const spec = isObj(part.spec) ? part.spec : {};
  return str(spec.kind) === "change" && isObj(spec.of) ? spec.of : {};
};

/** Whether an ask is several proposed settings: the record's own, every part a change a bundle may hold. */
export function isBundledSettingsAsk(ask: Row | null | undefined): boolean {
  const parts = Array.isArray(ask?.parts) ? (ask!.parts as Row[]) : [];
  return !!ask?.record_raised && parts.length > 1 && parts.every((p) => BUNDLED.has(str(ofPart(p).kind)));
}

/** The hub's own line for a change, and none for one it wrote none for (`setting.rs` `with_header`). */
const headerOf = (part: Row): string => {
  const first = Array.isArray(part.blocks) ? part.blocks.find(isObj) : null;
  return (first && bundleLead(first)?.what.trim()) || "";
};

/** The place a header line names, among those known here; null where it names none of them, or could mean two. */
function placeIn(what: string, projects: readonly Row[]): Scope | null {
  const named = [WORKSPACE, ...projects.map((p) => projectScope(str(p.id), projects))].filter(({ name }) => {
    const at = name ? what.lastIndexOf(` in ${name}`) : -1;
    const after = at < 0 ? "" : what.slice(at + 4 + name.length);
    return at > 0 && (after === "" || after.startsWith(": "));
  });
  const longest = Math.max(0, ...named.map((s) => s.name.length));
  const best = named.filter((s) => s.name.length === longest);
  return best.length === 1 ? best[0]! : null;
}

function projectScope(id: string, projects: readonly Row[], said = ""): Scope {
  const name = str(projects.find((p) => str(p.id) === id)?.name).trim();
  return { key: `project:${id}`, kind: "project", id, name: name || said || t("asks.w.project") };
}

/** The Scope row the hub drew for a new rule or role: its project by name, for one not read here. */
function scopeSaid(part: Row): string {
  for (const block of Array.isArray(part.blocks) ? part.blocks.filter(isObj) : []) {
    const item = (Array.isArray(block.items) ? block.items.filter(isObj) : []).find((i) => str(i.label) === "Scope");
    if (item) return str(item.value).trim();
  }
  return "";
}

/** Where one change is. `own`: the ask's own project, where an outcome is always proposed. */
export function scopeOf(part: Row, look: Look, own: string | null | undefined): Scope {
  const at = (scope: unknown): Scope | null => {
    if (!isObj(scope)) return null;
    if (str(scope.kind) === "workspace") return WORKSPACE;
    return str(scope.project) ? projectScope(str(scope.project), look.projects, scopeSaid(part)) : null;
  };
  const of = ofPart(part);
  const kind = str(of.kind);
  if (kind === "memory" && str(of.project)) return projectScope(str(of.project), look.projects);
  const routine = kind === "routine" && isObj(of.routine) ? at(of.routine.scope) : null;
  if (routine) return routine;
  if (kind === "outcome" && own) return projectScope(own, look.projects);
  const c = commandOf(part);
  const args = c?.args ?? {};
  const named = at(args.scope) ?? (str(args.project) ? projectScope(str(args.project), look.projects) : null);
  if (named) return named;
  const about = c?.name === "role.update" ? look.role(str(args.role)) : c?.name === "rule.edit" ? look.rule(str(args.rule)) : null;
  const read = at(about?.scope);
  if (read) return read;
  const what = headerOf(part);
  const placed = placeIn(what, look.projects);
  if (placed) return placed;
  // A role or a rule not read here (or gone) whose line names no place: an older hub left the workspace's unsaid too.
  if (c?.name === "role.update" || c?.name === "rule.edit") return UNKNOWN;
  // Any other the hub names no place for is the asker's own.
  if (what && !what.includes(" in ")) return own ? projectScope(own, look.projects) : WORKSPACE;
  return UNKNOWN;
}

/** How a bundle is reviewed, from its parts in the order asked. */
export function bundleOf(parts: readonly Row[], look: Look, own: string | null | undefined): Bundle {
  const groups = new Map<string, ScopeGroup>();
  const scopes = new Map<string, Scope>();
  for (const part of parts) {
    const scope = scopeOf(part, look, own);
    scopes.set(str(part.id), scope);
    const group = groups.get(scope.key) ?? { key: scope.key, scope, parts: [] };
    group.parts.push({ part, n: 0 });
    groups.set(scope.key, group);
  }
  const rank = (g: ScopeGroup) => (g.scope.kind === "workspace" ? 0 : g.scope.kind === "project" ? 1 : 2);
  const ordered = [...groups.values()].sort((a, b) => rank(a) - rank(b));
  // One not placed yet (its role still on its way here) never makes a page of groups that closes up again.
  const crossScope = ordered.filter((g) => g.scope.kind !== "unknown").length > 1;
  const laidOut = crossScope ? ordered.flatMap((g) => g.parts.map((x) => x.part)) : [...parts];
  const at = new Map(laidOut.map((p, i) => [str(p.id), i + 1]));
  for (const g of ordered) for (const x of g.parts) x.n = at.get(str(x.part.id))!;
  return {
    groups: ordered,
    crossScope,
    scopes,
    laidOut,
    changes: parts.length,
    projects: ordered.filter((g) => g.scope.kind === "project").length,
  };
}

/** How an answered change ended: made, said no to, answered in words, or said yes to and not made (it lapsed since). */
type End = "approved" | "not now" | "in words" | "not made";
const ENDS: readonly End[] = ["approved", "not now", "in words", "not made"];

const endOf = (part: Row): End | null => {
  const answer = isObj(part.answer) ? part.answer : {};
  const kind = str((isObj(answer.value) ? answer.value : {}).kind);
  if (kind === "yes" || kind === "always") return answer.lapsed ? "not made" : "approved";
  return kind === "no" ? "not now" : kind ? "in words" : null;
};

/** How several answered changes ended, a count each ("13 approved", "1 not now"), those that happened alone. */
const endCounts = (parts: readonly Row[]): Array<{ n: number; end: End }> => ENDS.map((end) => ({ end, n: parts.filter((p) => endOf(p) === end).length })).filter((x) => x.n > 0);

/**
 * How a place's changes ended, in a word or two: only once the ask is answered. One taken back whole keeps its yeses and
 * made none of them, so nothing is said of those.
 */
export function endedWords(parts: readonly Row[], state: string): string {
  if (state !== "answered" || parts.some((p) => !endOf(p))) return "";
  const counts = endCounts(parts);
  return counts.length === 1 ? t(ENDED[counts[0]!.end]) : counts.map(endSaid).join(t("asks.listComma"));
}

const ENDED = { approved: "asks.approved", "not now": "asks.w.notNow", "in words": "asks.end.inWords", "not made": "asks.notMade" } as const;
const ENDED_N = { approved: "asks.end.approvedN", "not now": "asks.bundle.no", "in words": "asks.bundle.words", "not made": "asks.end.notMadeN" } as const;
const endSaid = (x: { n: number; end: End }): string => t(ENDED_N[x.end], { n: x.n });

/**
 * The ask's facts, the first its count of changes: over how many projects, then, while it is open, whether its yeses are
 * made together, and once it is answered, how its changes ended.
 */
export function bundleFacts(bundle: Bundle, ask: { state: string; together: boolean }): string[] {
  return [
    bundle.changes === 1 ? t("asks.end.change") : t("asks.bundle.changes", { n: bundle.changes }),
    ...(bundle.crossScope && bundle.projects ? [bundle.projects === 1 ? t("asks.end.project") : t("asks.end.projects", { n: bundle.projects })] : []),
    ...(ask.state === "open" && ask.together ? [t("asks.end.together")] : []),
    ...(ask.state === "answered" ? endCounts(bundle.laidOut).map(endSaid) : []),
  ];
}

/** The places a thread's card leaves out, counted: projects, where they all are. */
export const morePlaces = (hidden: ReadonlyArray<Scope | null>): string => (hidden.every((s) => s?.kind === "project") ? hidden.length === 1 ? t("asks.end.moreProject") : t("asks.end.moreProjects", { n: hidden.length }) : t("asks.end.more", { n: hidden.length }));

/** What is picked for a bundle's open changes, as its actions read it: a change with Answer in words open is picked. */
export type Picks = { state: "none" | "some" | "yes" | "mix"; left: number; yes: number; no: number; words: number };
export const pickedAny = (q: { value: { kind?: unknown } | null; skipped: boolean; words: boolean }): boolean => !!q.value || q.skipped || q.words;
export function picksOf(qs: ReadonlyArray<{ value: { kind?: unknown } | null; skipped: boolean; words: boolean }>): Picks {
  const kind = (k: string) => qs.filter((q) => !q.words && q.value?.kind === k).length;
  const [left, yes, no] = [qs.filter((q) => !pickedAny(q)).length, kind("yes"), kind("no")];
  const words = qs.length - left - yes - no;
  return { state: left ? (left === qs.length ? "none" : "some") : yes === qs.length ? "yes" : "mix", left, yes, no, words };
}

/** The most characters of a rule's words a name keeps. */
const WORDS_MOST = 80;

/** A header line with its place taken off it: "Change the role gate-auditor: model". */
const withoutPlace = (what: string, scope: Scope): string => {
  const said = ` in ${scope.name}`;
  const at = scope.kind === "unknown" ? -1 : what.lastIndexOf(said);
  return at > 0 && /^(?:$|: )/.test(what.slice(at + said.length)) ? what.slice(0, at) + what.slice(at + said.length) : what;
};

/** A role's change by what changes, from the hub's own line ("Change the role gate-auditor: model and may use"): the role,
 *  and the fields besides the model, which is said by its own name. */
function roleChanged(what: string, name: string, model: string): string {
  const said = /^Change the role (.+): ([^:]+)$/.exec(what);
  const role = name || said?.[1] || (/^Change the role (.+)$/.exec(what)?.[1] ?? "");
  const fields = said?.[2] ?? "";
  const beside = model ? joinList(fields.split(/, | and /).filter((f) => f !== "model")) : fields;
  return role && beside ? labelled(role, beside) : role;
}

/** A change as it is named: what it changes, the model it moves a role to, where it is, and all three in a line. */
export type ChangeLabel = { name: string; model: string; scope: string; text: string };

/**
 * One change by name, saying what it does and told from every other: a role by its own and what changes in it (its new
 * model apart, `model`), a new one as new, a rule by its words, any other by the hub's line for it; and where it is,
 * apart, to be drawn before it. `text` is all of it, for a tooltip or a screen reader; the place only where the ask's
 * changes are in several (`crossScope`).
 */
export function partIndexLabel(part: Row, look: Look, scope: Scope, crossScope: boolean): ChangeLabel {
  const of = ofPart(part);
  const c = commandOf(part);
  const args = c?.args ?? {};
  const what = withoutPlace(headerOf(part), scope);
  const first = str(args.text).trim().split(/\r?\n/)[0]!.trim();
  const words = first.length > WORDS_MOST ? `${first.slice(0, WORDS_MOST - 1).trimEnd()}…` : first;
  const roleModel = c?.name === "role.create" || c?.name === "role.update" ? roleModelOf(pickOf(args)) : null;
  const model = roleModel ? modelAnswerWords({ kind: "model", model: roleModel }) : "";
  const fresh = (kind: "role" | "routine" | "outcome", name: string) => (name.trim() ? t(({ role: "asks.end.newRole", routine: "asks.end.newRoutine", outcome: "asks.end.newOutcome" } as const)[kind], { name: name.trim() }) : "");
  const byKind =
    c?.name === "role.create"
      ? fresh("role", str(args.name))
      : c?.name === "role.update"
        ? roleChanged(what, str(look.role(str(args.role))?.name).trim(), model)
        : c?.name === "rule.add" || c?.name === "rule.edit"
          ? words
          : str(of.kind) === "routine"
            ? fresh("routine", str((of.routine as Row | undefined)?.name))
            : str(of.kind) === "outcome"
              ? fresh("outcome", str(of.title))
              : str(of.kind) === "memory"
                ? t(of.on ? "asks.end.memoryOn" : "asks.end.memoryOff")
                : "";
  const name = byKind.trim() || what || (changeQuestion(part) ?? t("asks.kind.change")).replace(/[?？]$/, "");
  const place = crossScope && scope.kind !== "unknown" ? scopeShown(scope) : "";
  return { name, model, scope: place, text: joinFacts([place, name, model].filter(Boolean)) };
}
