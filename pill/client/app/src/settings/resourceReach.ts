// Resources (something only so many threads may hold at once) on General, and what a reach's sheet does with the
// hub's answer to `reach.set`, kept apart from the page so the unit tests read it with no page.

import type { Reach, ReachTarget, Row } from "@pill/sync";
import { isEverywhere, tidy } from "@pill/sync";
import { RAW_ID, plainWords } from "../shell/refusals";
import "../i18n/catalogs/en/settingsInline";
import { t } from "../i18n/t";
import { factComma, nameComma } from "./commas";

const text = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** What `reach.set` names a resource by (`ReachTarget::Resource`). */
export const resourceTarget = (r: Row): ReachTarget => ({ kind: "resource", resource: text(r.id) });

/** What `reach.set` is sent: the reach as the record keeps it, and whether to unbind what it would leave out. */
export const reachSetArgs = (target: ReachTarget, reach: Reach, force: boolean) => ({ target, reach: tidy(reach), force });

/** Personal & Home only: no project, every thread outside projects (the Isolated VM kept to one's own threads). */
export const PERSONAL_ONLY: Reach = { projects: { kind: "none" }, threads: { kind: "all_outside" } };

/** Whether a reach is Personal & Home only, and nothing more (no line, no project left out to matter). */
export const isPersonalOnly = (r: Reach): boolean => r.projects.kind === "none" && r.threads.kind === "all_outside" && !r.lines?.length;

/**
 * How a thing that inherits a reach (an Isolated VM: its machine's; a sandbox provider: everywhere) is set: as what it
 * inherits (`inherit`), Personal & Home only (`home`, the one-pick preset), or its own rows (`custom`). `customizing`:
 * Custom was picked over a preset, so its rows are what the member edits now.
 */
export type InheritMode = "inherit" | "home" | "custom";
export function inheritModeOf(inheriting: boolean, own: Reach, customizing: boolean): InheritMode {
  if (inheriting) return "inherit";
  return isPersonalOnly(own) && !customizing ? "home" : "custom";
}

/** The choices of "Mode": `same` names what it inherits ("Same as this machine", "Everywhere"). */
export const inheritModes = (same: string): Array<{ value: InheritMode; name: string }> => [
  { value: "inherit", name: same },
  { value: "home", name: t("settingsInline.resourceReach.personalHomeOnly") },
  { value: "custom", name: t("settingsInline.settings.custom2") },
];

/**
 * A machine's access as its row in the list says it, in tokens, none for what reaches everywhere: the machine's own
 * (`machine`, its place's reach), then its Isolated VM's while it sets one of its own (`vm`), each in `say`'s words.
 */
export function accessTokens(machine: Reach, vm: Reach | null, say: (r: Reach) => string): Array<{ kind: "machine" | "vm"; words: string }> {
  const out: Array<{ kind: "machine" | "vm"; words: string }> = [];
  if (!isEverywhere(machine)) out.push({ kind: "machine", words: say(machine) });
  // Its own reach set to everywhere narrows nothing: no token, as for the machine.
  if (vm && !isEverywhere(vm)) out.push({ kind: "vm", words: t("settingsInline.resourceReach.isolatedVm", { say: say(vm) }) });
  return out;
}

/** The most names a refusal lists before "and N more". */
export const NAMED_AT_MOST = 3;

/** A list the hub joined with ", ", said with at most `NAMED_AT_MOST` names: "A, B, C and 2 more". */
function fewNames(list: string): string {
  const names = list.split(", ").filter(Boolean);
  if (names.length <= NAMED_AT_MOST) return list;
  return t("settingsInline.resourceReach.more", { names: names.slice(0, NAMED_AT_MOST).join(nameComma()), n: names.length - NAMED_AT_MOST });
}

// The record's sentences for a reach that leaves out what stands on the thing (pill-record reach.rs): the list between
// the lead and the tail is what it would leave out, each by its name.
const LEFT_OUT: readonly RegExp[] = [
  /^(.+? is used by )(.+)(, which that reach leaves out: move or clear them first)$/,
  /^(.+? would leave out )(.+?)(, running there now: let it finish or move it first)$/,
  /^(.+? would leave out )(.+?)(: move them first, or force it to unbind them)$/,
  // An Isolated VM's or a provider's threads set to run there (`thread_targets_left_out`), with each way forcing ends.
  /^(.+? leaves out threads set to run there: )(.+)(; force it to (?:clear where they run|keep them blocked there|clear what can move and keep the rest blocked there))$/,
];

/**
 * A refused reach as the sheet says it. The hub names each thread, item and routine it would leave out by its name and
 * its id, and a job (or a thread with no title) by its id alone: said by the name, "a job" or "a thread", never an id;
 * past `NAMED_AT_MOST` names, "and N more". One of the record's own sentences is said as it is, whatever the names
 * hold (an agent names a resource `gpu_slot` or `boat.dev`); any other goes through `plainWords`.
 */
export function reachRefusal(reason: string, fallback = t("settingsInline.form.notChanged")): string {
  const named = reason
    .trim()
    .replace(/\s+/g, " ")
    // An untitled thread in a list of "{title} ({id})": "a thread", before the ids go.
    .replace(/([:,] )\([a-z]+_[0-9A-Za-z]{10,}\)/g, "$1a thread")
    .replace(/\s*\([a-z]+_[0-9A-Za-z]{10,}\)/g, "")
    .replace(/\bthe (job|thread) [a-z]+_[0-9A-Za-z]{10,}\b/g, "a $1");
  for (const shape of LEFT_OUT) {
    const m = shape.exec(named);
    if (!m) continue;
    const said = `${m[1]}${fewNames(m[2]!)}${m[3]}`;
    if (RAW_ID.test(said)) break;
    // As it is: its first word is the thing's own name ("gpu_slot", "iPhone rig", "mac-mini") or "That".
    return said;
  }
  return plainWords(named, fallback);
}

/**
 * Whether a refused reach is one the sheet offers to force ("Unbind them and save"): only threads that stand on the
 * thing (`stranded`), and not for a reach already forced. A resource held or waited on is a `conflict`: nothing to
 * unbind, so the words alone.
 */
export const offersUnbind = (rejected: string, force: boolean): boolean => !force && rejected === "stranded";

/**
 * How much of a resource is held, and its stock: "1 of 2 in use", "In use, 40 GB left", "5 GB left, running low" (in
 * words, not only its colour). More held than it now allows (`at_once` lowered under its holders) says so: "3 of 2 in
 * use".
 */
export function resourceUse(r: Row): string {
  const most = Math.max(1, count(r.at_once));
  const held = Array.isArray(r.holders) ? r.holders.length : 0;
  const parts = [!held ? t("settingsInline.resourceReach.free") : most === 1 && held === 1 ? t("settingsInline.deviceConnections.use") : t("settingsInline.resourceReach.use", { held, most })];
  const stock = r.stock as Row | null | undefined;
  if (stock && typeof stock.amount === "number") parts.push(t("settingsInline.resourceReach.left", { amount: String(stock.amount), v: text(stock.unit) ? ` ${text(stock.unit)}` : "" }));
  if (resourceLow(r)) parts.push(t("settingsInline.resourceReach.runningLow"));
  return parts.join(factComma());
}

/** Whether its stock is at or under the line below which it is low. */
export function resourceLow(r: Row): boolean {
  const stock = r.stock as Row | null | undefined;
  return !!stock && typeof stock.amount === "number" && typeof stock.low === "number" && stock.amount <= stock.low;
}

/** What Settings search finds of the resources on General: the section and each by its name; none while there are none. */
export function resourceFinds(names: string[]): Array<{ name: string; words: string; path: string[] }> {
  if (!names.length) return [];
  return [
    { name: "Resources", words: "resources used by who uses reach at once capacity stock", path: [] },
    ...names.filter(Boolean).map((name) => ({ name, words: "resource used by who uses", path: [] as string[] })),
  ];
}

/**
 * The threads an Isolated VM's or a sandbox provider's reach would leave out though they are set to run there, as the
 * hub's forceable refusal names them ("… leaves out threads set to run there: {title} ({id}), …; force it to …"): each
 * by its title ("a thread" with none), never its id; read by the id, so a title with a comma in it stays one name. And
 * what forcing does with them, by how the hub ends it: clears where every one runs ("clear where they run", no
 * `keeps`), keeps every one blocked there ("keep them blocked there", `keeps: "all"`: clearing would take it out of
 * its isolation or right back there), or clears those that can move and keeps the rest ("clear what can move and keep
 * the rest blocked there", `keeps: "some"`). Null for any other refusal (one a force cannot answer).
 */
export type TargetedRefusal = { names: string[]; keeps?: "all" | "some" };
export function targetedRefusal(reason: string): TargetedRefusal | null {
  const m = /leaves out threads set to run there: (.+); force it to (clear where they run|keep them blocked there|clear what can move and keep the rest blocked there)$/.exec(reason.trim());
  if (!m) return null;
  const id = "[a-z]+_[0-9A-Za-z]{10,}";
  // Each "{title} ({id})", joined with ", ": read by the id, so a title with a comma in it stays one name.
  const names = [...m[1]!.matchAll(new RegExp(`(?:^|, )(.*?) \\(${id}\\)`, "g"))].map((x) => x[1]?.trim() || t("settingsInline.reach.thread"));
  const keeps = m[2] === "keep them blocked there" ? "all" : m[2] === "clear where they run" ? null : "some";
  return keeps ? { names, keeps } : { names };
}

/** The names alone (`targetedRefusal`), for what read them before forcing could keep threads. */
export function targetedNames(reason: string): string[] | null {
  return targetedRefusal(reason)?.names ?? null;
}
