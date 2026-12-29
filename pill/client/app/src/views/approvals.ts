// What a View asks its owner to approve, in words (`ApprovalBar`, About this view): each action's name as a person reads
// it, where it runs, how often, what it fills, what it is given, and what became of an approval it had. Pure, so the unit
// tests read every case with no page (test/sidebar-views-s4-model.test.mjs).
//
// All of it is read off the View's own synced row and the workspace's machines. The script itself is the hub's alone and
// no read hands it out, so nothing here says what it does: only what it was published as.

import { every } from "../runs/words";
import { shownTitle, type Approver, type ViewAction, type ViewApproval, type ViewGiven, type ViewRow } from "./model";
import "../i18n/catalogs/en/views";
import { t } from "../i18n/t";

/** Short words an action's name is likely to hold, as they are written. A map: a name may hold any word (`constructor`). */
const WRITTEN: ReadonlyMap<string, string> = new Map([["api", "API"], ["ci", "CI"], ["csv", "CSV"], ["github", "GitHub"], ["pr", "PR"], ["prs", "PRs"], ["url", "URL"]]);

/** An action's or a dataset's name as a person reads it: `refresh-growth-metrics` is "Refresh growth metrics", `sync_prs` "Sync PRs". */
export function plainName(name: string): string {
  const words = name
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => WRITTEN.get(w) ?? w)
    .join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * How each of a View's names is said beside the others: in words, with the name itself after them where two would read
 * the same ("Sync PRs (sync-prs)" and "Sync PRs (sync_prs)"), or alone where it has no words.
 */
export function namesOf(names: readonly string[]): (name: string) => string {
  const read = new Map<string, number>();
  for (const name of new Set(names)) read.set(plainName(name), (read.get(plainName(name)) ?? 0) + 1);
  return (name) => {
    const words = plainName(name);
    return !words ? name : (read.get(words) ?? 0) > 1 ? `${words} (${name})` : words;
  };
}

/** The words for an id no machine has, the sandbox an agent published the action from (`approverOf`, model.ts), and for a provider's sandbox that is linked as a machine is. */
export const cloudSandbox = (): string => t("views.approve.cloudSandbox");

/**
 * Where an action runs: its machine's name, or `cloudSandbox`. Nothing for an action that names neither, nor while the
 * machines are still being read (`loaded` false): a machine is never called a sandbox because its row is not in yet.
 */
export function whereRuns(node: string | null, nodes: readonly Record<string, unknown>[], loaded: boolean): string {
  if (!node) return "";
  const row = nodes.find((x) => x.id === node);
  if (row?.sandbox) return cloudSandbox();
  if (row) return shownTitle(typeof row.name === "string" ? row.name : "") || t("views.about.aMachine");
  return loaded ? cloudSandbox() : "";
}

/** How often it runs on its own: "Every hour", "Every 15 minutes"; "Only when asked" with no schedule. */
export const whenRuns = (schedule_ms: number | null): string => (schedule_ms ? every(schedule_ms) : t("views.approve.onlyWhenAsked"));

/** What runs: a script, by what it is written in. */
export const scriptOf = (interpreter: string): string => t(interpreter === "py" ? "views.approve.pythonScript" : "views.approve.shellScript");

/** Who keeps a secret or a sign-in, in the words its own sheet has for it (`AUTH_COPY`, sidebar-pages/auth-sheet.ts). */
const KEPT = { hub: "views.approve.keptHub", node: "views.approve.keptMachine", page: "views.approve.keptView", workspace: "views.approve.keptAll" } as const satisfies Record<ViewGiven["from"], string>;

/** What stands in the way of an approval nobody can give, in a few words; null where somebody can. */
export const blockedBy = (who: Approver): string | null => (who === "removed" ? t("views.approve.machineRemoved") : who === "left" ? t("views.approve.ownerLeft") : who === "old" ? t("views.approve.hubOld") : null);

/** What became of the approval an action had, and what to say of it: null for one never approved, as far as its View's history says. */
export interface Lapsed {
  kind: "changed" | "often" | "rules";
  words: string;
}

/**
 * Why an action approved once waits again: it changed since (its script, its machine or what it is given: an approval is
 * of all of it at once), it runs more often than was approved, or the approval is from before today's rules. Which action
 * an approval was of is read off the kept versions, so one approved in a version no longer kept is said to be nothing.
 */
export function lapsedOf(v: Pick<ViewRow, "approved" | "versions">, a: ViewAction): Lapsed | null {
  const same = v.approved.filter((x) => x.closure_sha256 === a.closure_sha256 && x.node === a.target_node);
  if (same.length) {
    const now = same.filter((x) => x.policy_version > 0);
    if (!now.length) return { kind: "rules", words: t("views.approve.olderRules") };
    return { kind: "often", words: now.some((x) => x.approved_schedule_ms !== null) ? t("views.approve.moreOften") : t("views.approve.nowScheduled") };
  }
  const was = (x: ViewApproval) => v.versions.some((k) => k.actions.some((b) => b.name === a.name && b.closure_sha256 === x.closure_sha256 && b.target_node === x.node));
  return v.approved.some(was) ? { kind: "changed", words: t("views.approve.changedSince") } : null;
}

/** The asked-for action first, the rest in the View's own order. */
export const askedFirst = (actions: readonly ViewAction[], asked: string | null): ViewAction[] => [...actions.filter((a) => a.name === asked), ...actions.filter((a) => a.name !== asked)];

/** An action as its sheet shows it: as it was published, and the View it was read off, when it was last shown. */
export interface ShownAction {
  a: ViewAction;
  of: ViewRow;
}
/** What an open sheet shows: its actions, and how each is named beside the View's others. */
export interface ApprovalSheet {
  say: (name: string) => string;
  all: readonly ShownAction[];
}

/**
 * What the sheet shows of a View: the actions waiting as it opened, in the order they were then, and those alone for as
 * long as it is open (`was`). What the View tries, what is approved and what an agent publishes meanwhile move nothing in
 * it, so no Approve is ever under a press meant for another. Only one a press found published anew (`newer`) is shown as
 * it is now, in its own place.
 */
export function sheetOf(was: ApprovalSheet | null | undefined, v: ViewRow, waiting: readonly ViewAction[], newer: readonly string[]): ApprovalSheet {
  if (!was) return { say: namesOf(v.actions.map((a) => a.name)), all: waiting.map((a) => ({ a, of: v })) };
  const now = (x: ShownAction) => (newer.includes(x.a.name) ? v.actions.find((a) => a.name === x.a.name) : undefined);
  return { say: was.say, all: was.all.map((x) => ((a) => (a ? { a, of: v } : x))(now(x))) };
}

/**
 * How one shown stands in the View as it is now: it still waits; it is approved, here or on another device; it was
 * published anew (`changed`: anything of it, its script too), so a yes to what is shown is no yes to it; or it is gone.
 */
export function standsOf(v: Pick<ViewRow, "actions">, waiting: readonly ViewAction[], shown: ViewAction): "waits" | "approved" | "changed" | "gone" {
  const now = v.actions.find((a) => a.name === shown.name);
  if (!now?.target_node) return "gone";
  if (!waiting.some((a) => a.name === shown.name)) return "approved";
  return JSON.stringify(now) === JSON.stringify(shown) ? "waits" : "changed";
}

/**
 * Approves each as it is shown, in turn. `yes` are approved, by name; `anew` were published since, so a yes to what was
 * shown is given to none of them; `why` is what to say of the first that was not approved, empty when all were.
 */
export async function approveShown(
  these: readonly ShownAction[],
  deps: { stands: (x: ShownAction) => ReturnType<typeof standsOf>; say: (name: string) => string; approve: (a: ViewAction) => Promise<{ ok: true } | { ok: false; why: string }> },
): Promise<{ yes: string[]; anew: string[]; why: string }> {
  const yes: string[] = [];
  const anew: string[] = [];
  let why = "";
  for (const x of these) {
    const { name } = x.a;
    const now = deps.stands(x);
    if (now === "gone") why ||= t("views.approve.gone", { name: deps.say(name) });
    else if (now === "changed") {
      anew.push(name);
      why ||= t("views.approve.anew", { name: deps.say(name) });
    } else if (now === "approved") yes.push(name);
    else {
      const done = await deps.approve(x.a);
      if (done.ok) yes.push(name);
      else why ||= done.why;
    }
  }
  return { yes, anew, why };
}

/** What the bar says: what needs approval, then its facts. `short` is for a narrow bar. */
export interface ApprovalLine {
  title: string;
  detail: string[];
  short: string[];
}

/**
 * What the bar says of the actions waiting: one by its name, with who it waits for or what is in its way, and where and
 * how often it runs; more by their number, with their names (two of them, then how many more).
 */
export function approvalLine(v: Pick<ViewRow, "actions" | "approved" | "versions">, waiting: readonly ViewAction[], where: (a: ViewAction) => string, who: (a: ViewAction) => Approver): ApprovalLine {
  const [first, second] = waiting;
  if (!first) return { title: "", detail: [], short: [] };
  const say = namesOf(v.actions.map((a) => a.name));
  if (!second) {
    const by = who(first);
    const needs = blockedBy(by) ?? (by === "member" || by === "owners" ? t("views.screen.ownerApproves") : lapsedOf(v, first) ? t("views.approve.needsAgain") : t("views.screen.needsApproval"));
    const at = [needs, where(first)].filter(Boolean);
    return { title: say(first.name), detail: [...at, whenRuns(first.schedule_ms)], short: at };
  }
  const more = (names: string, n: number) => (n ? t("views.approve.more", { names, n: String(n) }) : names);
  return {
    title: needApproval(waiting.length),
    detail: [more(t("views.approve.two", { a: say(first.name), b: say(second.name) }), waiting.length - 2)],
    short: [more(say(first.name), waiting.length - 1)],
  };
}

/** How many wait: "1 action needs approval", "2 actions need approval". */
export const needApproval = (n: number): string => (n === 1 ? t("views.approve.needOne") : t("views.approve.needMany", { n: String(n) }));

/** A secret or a sign-in as it is listed: its name, and who keeps it. */
export interface Given {
  name: string;
  from: string;
}
/** A fact of an action's: words, or what it is given, a line each. */
export interface ApprovalFact {
  k: string;
  v: string | Given[];
}

/**
 * An action's facts for whoever reads its approval: first who gives it, or what is in its way, where that is not the
 * reader (`approver`: who, by name, where the app knows it); then why it waits again, what it changes, where and how
 * often it runs, and what it is given. One that says nothing is left out.
 */
export function approvalFacts(v: Pick<ViewRow, "actions" | "approved" | "versions">, a: ViewAction, where: string, who: Approver = "you", approver = ""): ApprovalFact[] {
  const given = (all: readonly ViewGiven[], say: (name: string) => string): Given[] => all.map((g) => ({ name: say(g.name), from: t(KEPT[g.from]) }));
  const theirs = who === "owners" ? t("views.approve.workspaceOwner") : who === "member" ? shownTitle(approver) || t("views.approve.ownerOf", { machine: where }) : "";
  const facts: ApprovalFact[] = [
    { k: t("views.approve.blocked"), v: blockedBy(who) ?? "" },
    { k: t("views.approve.approver"), v: theirs },
    { k: t("views.approve.reason"), v: lapsedOf(v, a)?.words ?? "" },
    { k: t("views.approve.updates"), v: a.dataset ? namesOf(v.actions.map((x) => x.dataset ?? ""))(a.dataset) : "" },
    { k: t("views.approve.runsOn"), v: where && `${where} · ${scriptOf(a.interpreter)}` },
    { k: t("views.approve.schedule"), v: whenRuns(a.schedule_ms) },
    { k: t("views.approve.secrets"), v: given(a.secrets, (name) => shownTitle(name) || t("views.approve.unnamed")) },
    { k: t("views.approve.signIns"), v: given(a.sign_ins, namesOf(a.sign_ins.map((g) => g.name))) },
  ];
  return facts.filter((f) => f.v.length);
}
