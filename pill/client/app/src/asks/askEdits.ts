// A proposal edited in Inbox before it is confirmed (Interactive Asks, slice 2; spec `pag_01M9TMXXNH6JHES2RV9YGN1N8T`,
// Pillar 2). A `change` part an agent proposed (a rule's words, a new outcome, a role made or changed, a routine's words
// and model, a new project, or a whole project's setup) is drawn as fields the member can change in place; nothing is
// sent while they type. The member's version is kept with what the part holds (`held.ts`: `edit`), by ask and part, so
// the card and Inbox both show the same edit, and it goes when the part is answered or put away. Confirming
// sends it first, as one typed `ask.edit` patch with the revision it was read at (`askEditSend.ts`), then the yes.
//
// Pure (`refusalWords.ts` is too): what a part proposes, a draft of it, whether a draft differs, and the patch it sends, so the row's tick
// (`rowAnswer.ts`) and the units read it without a page. Never an id, a scope, what a role picks up or may use, nor a
// routine's programs: only what `ProposalPatch` names.

import type { Row } from "@pill/sync";
import { refusalWords } from "./refusalWords";
import { pickedSpeed, speedWord } from "../kit/modelPick";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/inbox";
import { joinFacts } from "../i18n/join";

const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const isObj = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

// ── Models: as a role keeps one (`RoleModel`), and as the picker holds one (`PickValue`) ─────────────────────────────

/** A model as the unified picker holds it (`kit/modelPick.ts`'s `PickValue`); a speed only where one is set. */
export type ModelPick = { model: string | null; harness: string | null; effort: string | null; speed?: string | null };

/** A role's model (`{ model, harness?, effort?, speed? }`) as the picker holds it; none when it names no model. */
export function pickOf(rm: unknown): ModelPick | null {
  if (!isObj(rm)) return null;
  const model = str(rm.model).trim();
  if (!model) return null;
  const out: ModelPick = { model, harness: str(rm.harness).trim() || null, effort: str(rm.effort).trim() || null };
  const speed = pickedSpeed(str(rm.speed));
  if (speed) out.speed = speed;
  return out;
}

/** The picker's value as a role's model is sent (`RoleModel`): its fields left out where unset; none without a model. */
export function roleModelOf(v: ModelPick | null | undefined): Row | null {
  const model = str(v?.model).trim();
  if (!model) return null;
  const out: Row = { model };
  if (str(v?.harness).trim()) out.harness = str(v?.harness).trim();
  if (str(v?.effort).trim()) out.effort = str(v?.effort).trim();
  if (pickedSpeed(v?.speed)) out.speed = pickedSpeed(v?.speed);
  return out;
}

/** A model as a row prints it: its name, then its effort and its speed where set ("claude-opus-5-5, high, Fast"). */
export function modelWords(rm: unknown): string {
  const p = pickOf(rm);
  if (!p) return "";
  return joinFacts([p.model!, p.effort ?? "", speedWord(p.speed)].filter(Boolean));
}

// ── What a part proposes ─────────────────────────────────────────────────────────────────────────────────────────

/** The kinds of proposal Inbox edits, as `ProposalPatch` names them. */
export type EditKind = "rule" | "outcome" | "role" | "routine" | "project_create" | "project_setup";

/** One field of a role the proposal says, so the editor draws only those. */
export type RoleField = "name" | "text" | "model" | "at_once";

/** A proposal's editable fields as proposed: the editor's start, and what a draft is weighed against. */
export type Proposal =
  | { kind: "rule"; text: string }
  | { kind: "outcome"; title: string; statement: string }
  | { kind: "role"; create: boolean; fields: RoleField[]; name: string; text: string; model: ModelPick | null; at_once: number | null }
  | { kind: "routine"; name: string; prompt: string | null; model: ModelPick | null; modelEditable: boolean; program: boolean }
  | { kind: "project_create"; name: string; icon: Row | null; hive: ModelPick | null; workhorse: ModelPick | null }
  | { kind: "project_setup"; setup: Row; sealed: boolean };

const ofOf = (part: Row): Row | null => {
  const s = isObj(part.spec) ? part.spec : {};
  return str(s.kind) === "change" && isObj(s.of) ? s.of : null;
};

/** A count as a role keeps it: none (no limit), or a whole number of at least one. */
const atOnce = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 1 ? Math.round(v) : null);

/** What a `change` part proposes, as fields the member can edit; none for a part Inbox never edits. */
export function proposalOf(part: Row | null | undefined): Proposal | null {
  if (!part) return null;
  const of = ofOf(part);
  if (!of) return null;
  const spec = part.spec as Row;
  switch (str(of.kind)) {
    case "rule":
      // A rule's change asked in words: its words after.
      return { kind: "rule", text: str(spec.after) };
    case "outcome":
      return { kind: "outcome", title: str(of.title), statement: str(of.statement) };
    case "routine": {
      const r = isObj(of.routine) ? of.routine : {};
      const does = isObj(r.does) ? r.does : {};
      const turn = str(does.kind) === "turn";
      const inProject = str((isObj(r.scope) ? r.scope : {}).kind) === "project";
      return {
        kind: "routine",
        name: str(r.name),
        prompt: turn ? str(does.text) : null,
        model: turn ? pickOf({ model: does.model, harness: does.harness, effort: does.effort, speed: does.speed }) : null,
        // A project's routine runs as its Hive, on the Hive's model: never set here.
        modelEditable: turn && !inProject,
        // Only a script is a program, shown read only beneath; a routine that files a task or runs a check has none.
        program: str(does.kind) === "script",
      };
    }
    case "project_setup":
      return isObj(of.setup) ? { kind: "project_setup", setup: of.setup, sealed: !!of.sealed_origin } : null;
    case "setting": {
      const c = isObj(of.command) ? of.command : {};
      const a = isObj(c.args) ? c.args : {};
      switch (str(c.name)) {
        case "rule.add":
          // A standing approval is never its words alone: its gate and limits are read as the record drew them.
          return isObj(a.kind) && str(a.kind.kind) === "standing" ? null : { kind: "rule", text: str(a.text) };
        case "rule.edit":
          // Only a change of its words is edited here: one that leaves them (its privacy) has none to edit, and one
          // that sets a standing approval is read as drawn, never as words.
          if (a.standing !== undefined && a.standing !== null) return null;
          return a.text !== undefined && a.text !== null ? { kind: "rule", text: str(a.text) } : null;
        case "role.create":
          return { kind: "role", create: true, fields: ["name", "text", "model", "at_once"], name: str(a.name), text: str(a.text), model: pickOf(a), at_once: atOnce(a.at_once) };
        case "role.update": {
          // Only what the change touches: a field it leaves alone is not the member's to set here.
          const clear = list(a.clear).map(str);
          const fields: RoleField[] = [];
          if (a.name !== undefined && a.name !== null) fields.push("name");
          if (a.text !== undefined && a.text !== null) fields.push("text");
          if (str(a.model) || clear.includes("model")) fields.push("model");
          if (a.at_once !== undefined && a.at_once !== null ? true : clear.includes("at_once")) fields.push("at_once");
          if (!fields.length) return null;
          return { kind: "role", create: false, fields, name: str(a.name), text: str(a.text), model: pickOf(a), at_once: atOnce(a.at_once) };
        }
        case "project.create":
          return { kind: "project_create", name: str(a.name), icon: isObj(a.icon) ? a.icon : null, hive: pickOf(a.hive), workhorse: pickOf(a.workhorse) };
        default:
          return null;
      }
    }
    default:
      return null;
  }
}

/**
 * The harness a change to a role leaves it in: the role's own (`role`, its row), where the change neither names one nor
 * empties it. A model that several harnesses run stays in that one, whichever the catalogue lists first.
 */
export function harnessKept(part: Row | null | undefined, role: Row | null | undefined): string | null {
  const of = ofOf(part ?? {});
  const c = isObj(of?.command) ? of!.command : {};
  const a = isObj(c.args) ? c.args : {};
  if (str(c.name) !== "role.update" || str(a.harness).trim() || list(a.clear).map(str).includes("harness")) return null;
  return str(role?.harness).trim() || null;
}

/** Whether a part is a whole project's setup (`project.propose`). */
export const isProjectSetup = (part: Row | null | undefined): boolean => str(ofOf(part ?? {})?.kind) === "project_setup";

/** Whether a yes to a part makes a project: a whole setup, or one a thread asked for (`project.create`). */
export const makesProject = (part: Row | null | undefined): boolean => isProjectSetup(part) || !!asksProject(part);

/** The project a thread asked for (`project.create`), as its ask keeps it. */
function asksProject(part: Row | null | undefined): Row | null {
  const of = ofOf(part ?? {});
  const command = str(of?.kind) === "setting" && isObj(of!.command) ? of!.command : null;
  return str(command?.name) === "project.create" && isObj(command!.args) ? command!.args : null;
}

/** A proposed project's name, as its setup says it. */
export function setupName(part: Row | null | undefined): string {
  const of = ofOf(part ?? {});
  return str((isObj(of?.setup) ? of!.setup : {}).name).trim();
}

/** What a proposal held before it was a name, an icon and a team: an older hub still makes each on the yes. */
const OLD_SECTIONS = ["summary", "roles", "folders", "places", "repos", "gates", "memory", "rules", "outcomes", "first_discussion"] as const;

/**
 * Whether the hub said it makes a proposed project's team and nothing else (`project_propose_team`): told by the module
 * that reads the line (`setupPush.ts`), as this one reads no page. Not said, or not known yet: taken for an older hub.
 */
let teamAlone: () => boolean = () => false;
export function readTeamAloneWith(fn: () => boolean): void {
  teamAlone = fn;
}

/**
 * Whether a proposed project holds sections its editor does not draw and its hub would still make: shared folders, gates
 * that go ahead on their own, rules. The app can be newer than its hub (the phone's carries its own screens), so these
 * are shown as the hub drew them, never confirmed unseen. A hub that makes the team alone leaves them out.
 */
export function unseenSections(part: Row | null | undefined): boolean {
  const of = ofOf(part ?? {});
  if (str(of?.kind) !== "project_setup" || teamAlone()) return false;
  const s = isObj(of!.setup) ? of!.setup : {};
  return OLD_SECTIONS.some((k) => {
    const v = s[k];
    return Array.isArray(v) ? v.length > 0 : v !== undefined && v !== null && v !== "";
  });
}

/**
 * Whether a row's tick may confirm a proposed project unseen: never when it was asked from a sealed side (the project is
 * open work all the same) or its hub would make more than the row and the editor say, so the member reads it on the ask
 * first.
 */
export function setupTicks(part: Row | null | undefined): boolean {
  const of = ofOf(part ?? {});
  return str(of?.kind) !== "project_setup" || !(of!.sealed_origin || unseenSections(part));
}

/**
 * The project a member's yes to a setup made, and its Project setup discussion, as the record kept them on the part;
 * none until then. `thread` is null where the hub named none (an ask answered before it did).
 */
export function setupMade(part: Row | null | undefined): { project: string; thread: string | null } | null {
  const of = ofOf(part ?? {});
  // One a thread asked for: its ids are kept on the command once the yes made it.
  const asked = asksProject(part);
  if (asked) return str(asked.id) ? { project: str(asked.id), thread: str(asked.setup_thread) || null } : null;
  if (str(of?.kind) !== "project_setup") return null;
  const project = str(of!.made);
  return project ? { project, thread: str(of!.setup_thread) || null } : null;
}

// ── A whole project's setup, as the member edits it ─────────────────────────────────────────────────────────────────

/** A setup's draft: the setup as edited, a name, an icon and its team. */
export type SetupDraft = { setup: Row };

/** Said on a project proposed from a sealed side (the record's `NEW_PROJECT_IS_OPEN`, word for word). */
export const NEW_PROJECT_IS_OPEN = (): string => t("inbox.edit.openProject");


// ── Drafts and their patches ─────────────────────────────────────────────────────────────────────────────────────

/** What a draft holds: the proposal's fields as the member left them. */
export type Draft = Exclude<Proposal, { kind: "project_setup" }> | { kind: "project_setup"; draft: SetupDraft };

/** A draft that starts as proposed. */
export function draftOf(p: Proposal): Draft {
  if (p.kind === "project_setup") return { kind: "project_setup", draft: { setup: { ...p.setup } } };
  return { ...p } as Draft;
}

/** Values the hub keeps the same, for comparing: trimmed words, nothing and empty alike, keys in one order. */
function canon(v: unknown): unknown {
  if (typeof v === "string") return v.trim();
  if (v === undefined || v === null) return null;
  if (Array.isArray(v)) return v.length ? v.map(canon) : null;
  if (isObj(v)) {
    const out: Row = {};
    for (const k of Object.keys(v).sort()) {
      const c = canon(v[k]);
      if (c !== null && c !== "" && c !== false) out[k] = c as Row[string];
    }
    return Object.keys(out).length ? out : null;
  }
  return v;
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const trimmed = (v: unknown) => str(v).trim();

/** The fields of a setup a `project_setup` patch replaces whole, in the order the editor draws them. */
const SETUP_FIELDS = ["name", "icon", "hive", "workhorse"] as const;

/**
 * The `ProposalPatch` a draft sends: only the fields it changed, each as `ask.edit` takes it; none when it changed
 * nothing (then nothing is sent, and the part is not edited).
 */
export function patchOf(p: Proposal, d: Draft): Row | null {
  if (p.kind !== d.kind) return null;
  switch (d.kind) {
    case "rule": {
      const was = p as Extract<Proposal, { kind: "rule" }>;
      return same(was.text, d.text) ? null : { kind: "rule", text: trimmed(d.text) };
    }
    case "outcome": {
      const was = p as Extract<Proposal, { kind: "outcome" }>;
      const out: Row = { kind: "outcome" };
      if (!same(was.title, d.title)) out.title = trimmed(d.title);
      if (!same(was.statement, d.statement)) out.statement = trimmed(d.statement);
      return Object.keys(out).length > 1 ? out : null;
    }
    case "role": {
      const was = p as Extract<Proposal, { kind: "role" }>;
      const out: Row = { kind: "role" };
      if (was.fields.includes("name") && !same(was.name, d.name)) out.name = trimmed(d.name);
      if (was.fields.includes("text") && !same(was.text, d.text)) out.text = trimmed(d.text);
      if (was.fields.includes("model") && !same(roleModelOf(was.model), roleModelOf(d.model))) {
        const rm = roleModelOf(d.model);
        if (rm) out.model = rm;
        else out.clear_model = true;
      }
      if (was.fields.includes("at_once") && was.at_once !== d.at_once) {
        if (d.at_once === null) out.clear_at_once = true;
        else out.at_once = d.at_once;
      }
      return Object.keys(out).length > 1 ? out : null;
    }
    case "routine": {
      const was = p as Extract<Proposal, { kind: "routine" }>;
      const out: Row = { kind: "routine" };
      if (!same(was.name, d.name)) out.name = trimmed(d.name);
      // Never a program's: a routine that runs one is edited by its name alone.
      if (was.prompt !== null && !same(was.prompt, d.prompt)) out.prompt = trimmed(d.prompt);
      if (was.modelEditable && !same(roleModelOf(was.model), roleModelOf(d.model))) {
        const rm = roleModelOf(d.model);
        if (rm) out.model = rm;
        else out.clear_model = true;
      }
      return Object.keys(out).length > 1 ? out : null;
    }
    case "project_create": {
      const was = p as Extract<Proposal, { kind: "project_create" }>;
      const out: Row = { kind: "project_create" };
      if (!same(was.name, d.name)) out.name = trimmed(d.name);
      if (!same(was.icon, d.icon)) out.icon = d.icon ?? null;
      // A new project's team always has a model: one picked replaces it, and none leaves it as proposed.
      for (const key of ["hive", "workhorse"] as const) {
        const rm = roleModelOf(d[key]);
        if (rm && !same(roleModelOf(was[key]), rm)) out[key] = rm;
      }
      return Object.keys(out).length > 1 ? out : null;
    }
    case "project_setup": {
      const was = (p as Extract<Proposal, { kind: "project_setup" }>).setup;
      const now = d.draft.setup;
      const out: Row = { kind: "project_setup" };
      for (const key of SETUP_FIELDS) {
        // An icon or a role's model taken away is sent as `null`: none, or the workspace's default.
        if (!same(was[key], now[key])) out[key] = (key === "name" ? trimmed(now[key]) : (now[key] ?? null)) as Row[string];
      }
      return Object.keys(out).length > 1 ? out : null;
    }
  }
}

/**
 * Whether a proposal's own blocks stay beside its open editor: a role's (its grants, what it may use or decide, what
 * it picks up, where it runs) and a routine's (its schedule, target and programs) say what no field edits. A rule, an
 * outcome or a new project say all of it in their fields.
 */
export const keepsBlocks = (p: Proposal | null | undefined): boolean => p?.kind === "role" || p?.kind === "routine";

/** Whether a part holds an edit of the member's that differs from what it proposes now. */
export function editDirty(part: Row | null | undefined, edit: { draft?: unknown } | null | undefined): boolean {
  const p = proposalOf(part);
  const d = edit?.draft as Draft | undefined;
  return !!p && !!d && patchOf(p, d) !== null;
}

/** The `ask.edit` patch a part's held edit sends; none when it differs in nothing. */
export function askEditPatch(part: Row | null | undefined, edit: { draft?: unknown } | null | undefined): Row | null {
  const p = proposalOf(part);
  const d = edit?.draft as Draft | undefined;
  const proposal = p && d ? patchOf(p, d) : null;
  return proposal ? { kind: "change", proposal } : null;
}

/** Whether the member edited the part: here, not sent yet, or already kept by the hub (`edited_by_member`). */
export function editedByMember(part: Row | null | undefined, edit: { draft?: unknown } | null | undefined): boolean {
  return !!part?.edited_by_member || editDirty(part, edit);
}

/** The main button of a proposed project: "Create project", "Create project (edited)" once the member edited it. */
export function createProjectLabel(edited: boolean): string {
  return edited ? t("inbox.edit.createEdited") : t("inbox.createProject");
}

// ── A `text` part's editable proposal (`initial`) ────────────────────────────────────────────────────────────────

/** The proposal a `text` part starts filled with (`initial`); empty for none. */
export const initialOf = (part: Row | null | undefined): string => str((isObj(part?.spec) ? (part!.spec as Row) : {}).initial);

/** Whether the words held for a `text` part differ from the proposal it started with: "Edited", with Reset. */
export function textEdited(part: Row | null | undefined, words: string | undefined): boolean {
  const initial = initialOf(part);
  return !!initial && words !== undefined && words.trim() !== initial.trim();
}

// ── A `model` part ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A `model` part's suggestion, as the picker holds it; none when the asker suggested none. Always at Standard: a speed
 * is the member's alone to pick, so one an asker suggests is never shown as chosen nor sent with the suggestion.
 */
export function suggestedOf(part: Row | null | undefined): ModelPick | null {
  const p = pickOf((isObj(part?.spec) ? (part!.spec as Row) : {}).suggested);
  if (p) delete p.speed;
  return p;
}

/** Whether a `model` part may be answered "Use default" (no model). */
export const allowsClear = (part: Row | null | undefined): boolean => !!(isObj(part?.spec) ? (part!.spec as Row) : {}).allow_clear;

/**
 * A `model` part's answer from what is held: the member's pick (`null`: Use default, where the part allows it), else the
 * asker's suggestion; none while neither is there.
 */
export function modelAnswer(part: Row, held: ModelPick | null | undefined): Row | null {
  if (held === null) return allowsClear(part) ? { kind: "model" } : null;
  const v = held ?? suggestedOf(part);
  const rm = roleModelOf(v);
  return rm ? { kind: "model", model: rm } : null;
}

/** How a `model` answer reads on a row or in the bar: the model and its effort, or "Use default". */
export function modelAnswerWords(value: Row | null | undefined): string {
  if (!value || str(value.kind) !== "model") return "";
  return value.model ? modelWords(value.model) : t("inbox.edit.useDefault");
}

// ── Why an edit was not taken ────────────────────────────────────────────────────────────────────────────────────

/** The fields `named()` refuses empty, as the member reads what to do. */
const EMPTY: Record<string, string> = {
  get "a project's name"() { return t("inbox.edit.nameProject"); },
  get "a role's name"() { return t("inbox.edit.nameRoles"); },
  get "a rule's text"() { return t("inbox.edit.ruleEmpty"); },
  get "an outcome's title"() { return t("inbox.edit.outcomeTitles"); },
  get "a routine's name"() { return t("inbox.edit.nameRoutine"); },
  get "a routine's prompt"() { return t("inbox.edit.sayRoutine"); },
};

/** Said when an edit did not reach the hub: the same press later may well be taken. */
export const EDIT_NOT_SENT = (): string => t("inbox.noConnection");

/**
 * Why the hub did not take the member's edit, in words that say what to change, never "Try again" for a refusal the
 * same edit would meet again (an empty name): only a connection that failed is tried again.
 */
export function editRefusalWords(reason: string): string {
  const r = reason.trim();
  const low = r.toLowerCase();
  if (low.includes("connection") || low.includes("offline") || low.includes("timed out") || low.includes("network")) return EDIT_NOT_SENT();
  // About the ask, not the edit (answered or withdrawn meanwhile, another member's, Hive's): said as any answer's is.
  // The hub's own words for those, matched whole.
  if (/answered or withdrawn|answered already|already answered|was withdrawn|another member|is for hive|member's to answer/.test(low)) return refusalWords(r);
  const empty = /^(.+?) cannot be empty/i.exec(r);
  if (empty) return EMPTY[empty[1]!.trim()] ?? t("inbox.edit.empty", { field: cap(empty[1]!.trim()) });
  if (/pick a model/i.test(r)) return t("inbox.edit.pickModel");
  // Any other: never the hub's own words (a command's or a field's names), only what to do.
  return EDIT_NOT_TAKEN();
}

/** Said for an edit refused for a reason not named above: the same edit is refused again, so check the fields. */
export const EDIT_NOT_TAKEN = (): string => t("inbox.edit.notTaken");

const cap = (w: string): string => (w ? w.charAt(0).toUpperCase() + w.slice(1) : w);
