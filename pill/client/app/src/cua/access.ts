// Computer use access on one machine (CU spec 3.6, 6.2 to 6.6; CUA Slice 6B): the pure rules the shared access panel
// (`CuaAccessPanel.tsx`) reads, wherever it is drawn: a `computer_use` ask in Inbox, its card in a thread, and the
// thread's recovery card. One phase a machine is in, the one thing to press for it, and the permission rows to list.
// Read from the machine's row (`cua`, the member's settings; `computer_use`, what the node reports) and whether it is
// connected. Pure, so the tests read it with no page (test/cua-ask-ui.test.mjs).

import { CUA_PERMISSIONS, CUA_WORDS, allAppsLine, cuaSays, leadLine, overrideSteps } from "../kit/permission";
import type { Machine, PermissionSays, Press } from "../kit/permission";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/jobs";

type Rec = Record<string, unknown>;
const s = (v: unknown): string => (typeof v === "string" ? v : "");
const rec = (v: unknown): Rec => (v && typeof v === "object" ? (v as Rec) : {});

/**
 * Where a machine's computer use stands, the first that holds. `ready` is the record's own rule
 * (`record/src/reduce/cua.rs` `cua_ready_for`), so the panel says ready exactly when the record answers the ask:
 * - `unknown`: no row for the machine here (removed). A row still loading is `checking`.
 * - `offline`: the machine is not connected.
 * - `off`: the member turned computer use off on it.
 * - `checking`: on, and the machine has not reported yet (no report, no `checked_at`, a required row not checked, or
 *   a permission the ask names that this system has and the machine has not reported).
 * - `no_driver`: the machine has no computer use driver: nothing to set up here.
 * - `restart`: a required grant (or one the ask names) waits for computer use to restart.
 * - `driver_error`: the machine said what went wrong (`last_error`), running or not.
 * - `needs`: a required permission, or one the ask names, is not granted.
 * - `ready`: everything required (and asked) is granted and applied, and no error is said.
 */
export type CuaPhase = "unknown" | "offline" | "off" | "checking" | "no_driver" | "restart" | "driver_error" | "needs" | "ready";

/** The wire's name of a permission as the kit's words name it (`kit/permission.ts`). */
export const KIT_ID: Readonly<Record<string, string>> = { admin_apps: "administrator_apps" };

/** A permission's wire state as the row's words read it: granted, restart, denied or unknown (as Places reads it). */
export function kitState(state: unknown): "granted" | "restart" | "denied" | "unknown" {
  const v = s(state);
  if (v === "granted" || v === "not_applicable") return "granted";
  if (v === "restart_required") return "restart";
  if (v === "denied" || v === "not_found" || v === "unavailable") return "denied";
  return "unknown";
}

/** The permissions the machine reported (`computer_use.permissions.items`). */
export function reportedItems(n: Rec | null | undefined): Rec[] {
  const items = rec(rec(rec(n?.computer_use).permissions)).items;
  return Array.isArray(items) ? (items as unknown[]).map(rec).filter((p) => !!s(p.name)) : [];
}

/** What a Mac says beside its permissions: its macOS by number, the app they are listed under ("" where unsaid), and
 *  whether Accessibility is allowed for some apps alone. */
export function macOf(n: Rec | null | undefined): { macos: string; app: string; some: boolean } {
  const cu = rec(n?.computer_use);
  return { macos: s(rec(rec(cu.permissions).extra).macos), app: s(cu.host_app_name).trim(), some: someAppsOnly(n) };
}

/** Accessibility is allowed for some apps alone (macOS 27.3): said beside a row that is not granted. */
export function someAppsOnly(n: Rec | null | undefined): boolean {
  return s(rec(rec(rec(n?.computer_use).permissions).extra).accessibility) === "some_apps";
}

/** What went wrong last, as the machine says it (`computer_use.last_error`). */
export function driverError(n: Rec | null | undefined): string {
  return s(rec(n?.computer_use).last_error).trim();
}

/** A required grant (or one the ask names) waits for computer use to restart, as the record reads it. */
export function restartRequired(n: Rec | null | undefined, extra: readonly string[] = []): boolean {
  return reportedItems(n).some((p) => s(p.state) === "restart_required" && (p.required === true || extra.includes(s(p.name))));
}

/** The permissions a machine of this system reports (the record's `reported_on`): one it has not reported is awaited. */
export function reportedOn(n: Rec | null | undefined): readonly string[] {
  const os = s(n?.os).toLowerCase();
  const has = (name: string) => reportedItems(n).some((p) => s(p.name) === name);
  if (os.includes("mac") || os.includes("darwin") || has("accessibility") || has("screen_recording")) return ["accessibility", "screen_recording", "automation", "full_disk_access"];
  if (os.includes("windows") || has("admin_apps")) return ["desktop_session", "admin_apps"];
  if (os.trim() || has("desktop_session") || has("screen_and_input")) return ["desktop_session"];
  return [];
}

/** The permissions an ask names beyond those computer use always needs, trimmed, each once. */
export function askedExtra(permissions: unknown): string[] {
  const list = Array.isArray(permissions) ? (permissions as unknown[]).map((p) => s(p).trim()).filter(Boolean) : [];
  return [...new Set(list)];
}

/** Where a machine's computer use stands (`CuaPhase`), for an ask that names `extra` permissions too. */
export function accessPhase(n: Rec | null | undefined, online: boolean, extra: readonly string[] = []): CuaPhase {
  if (n === undefined) return "checking";
  if (!n) return "unknown";
  if (!online) return "offline";
  if (rec(n.cua).enabled === false) return "off";
  const st = n.computer_use;
  if (!st || typeof st !== "object") return "checking";
  const cu = st as Rec;
  if (cu.available !== true) return "no_driver";
  if (restartRequired(n, extra)) return "restart";
  if (driverError(n)) return "driver_error";
  const items = reportedItems(n);
  const usable = (p: Rec | undefined) => !!p && kitState(p.state) === "granted";
  if (items.some((p) => p.required === true && kitState(p.state) === "denied")) return "needs";
  // A permission the ask names is needed until it is usable, never asked yet included (Automation's Allow).
  if (extra.some((name) => { const p = items.find((x) => s(x.name) === name); return !!p && !usable(p); })) return "needs";
  // The record answers only on a checked report, every required row usable, and each named permission this system
  // has reported usable: until then the machine is still being checked.
  if (rec(cu.permissions).checked_at == null) return "checking";
  if (items.some((p) => p.required === true && !usable(p))) return "checking";
  const has = reportedOn(n);
  if (extra.some((name) => has.includes(name) && !items.some((p) => s(p.name) === name))) return "checking";
  return "ready";
}

/**
 * Whether the panel asks the machine for a fresh report while it is drawn (CU 6.5): while something can change, and
 * on an ask while it is ready too. The record answers an ask raised on a machine that was ready already only when
 * someone looks again (`node.cua_refresh`): the node reports nothing new by itself.
 */
export function keepsChecking(phase: CuaPhase, mode: "ask" | "recovery" = "recovery"): boolean {
  if (mode === "ask" && phase === "ready") return true;
  return phase === "checking" || phase === "needs" || phase === "restart" || phase === "driver_error";
}

/** How often the panel asks for a fresh report while it is drawn (CU 6.5). */
export const RECHECK_MS = 5000;

/** The panel's mark and title, by phase, for the machine named (`here`: this computer, never named). */
export function phaseHead(phase: CuaPhase, machine: string, here: boolean): { icon: string; title: string; fault?: boolean } {
  const named = !here && !!machine;
  switch (phase) {
    case "unknown":
      return { icon: "i-laptop", title: t("jobs.cua.unknown") };
    case "offline":
      return { icon: "i-laptop", title: machine ? t("jobs.cua.offline", { machine }) : t("jobs.cua.offlineThis") };
    case "off":
      return { icon: "i-laptop", title: named ? t("jobs.cua.offOn", { machine }) : t("jobs.cua.off") };
    case "checking":
      return { icon: "i-laptop", title: named ? t("jobs.cua.checkingOn", { machine }) : t("jobs.cua.checking") };
    case "no_driver":
      return { icon: "i-laptop", title: named ? t("jobs.cua.noDriverOn", { machine }) : t("jobs.cua.noDriver") };
    case "driver_error":
      return { icon: "i-fault", title: t("jobs.cua.driverError"), fault: true };
    case "ready":
      return { icon: "i-check", title: t("jobs.cua.ready") };
    default:
      return { icon: "i-lock", title: named ? t("jobs.cua.needsOn", { machine }) : t("jobs.cua.needs") };
  }
}

/** The fallback for a machine's reason that is not plain words (CU 8.3). */
export const DRIVER_FALLBACK = (): string => t("jobs.cua.driverFallback");

/** The panel's one line under its title, by phase. A restart's line is said under the rows, beside its button. */
export function phaseLine(phase: CuaPhase, machine: string): string {
  switch (phase) {
    case "unknown":
      return t("jobs.cua.line.unknown");
    case "offline":
      return machine ? t("jobs.cua.line.offline", { machine }) : t("jobs.cua.line.offlineThis");
    case "off":
      return t("jobs.cua.line.off");
    case "no_driver":
      return t("jobs.cua.line.noDriver");
    case "ready":
      return t("jobs.cua.line.ready");
    default:
      return "";
  }
}

/** The line beside Restart (CU 8.3). */
export const RESTART_LINE = (): string => t("jobs.cua.line.restart");

/** The words of the panel's buttons (CU 8.3), and what each says while its answer is out. */
export const CUA_ACT = {
  get turnOn() {
    return t("jobs.cua.act.turnOn");
  },
  get turningOn() {
    return t("jobs.cua.act.turningOn");
  },
  get restart() {
    return t("jobs.cua.act.restart");
  },
  get restarting() {
    return t("jobs.cua.act.restarting");
  },
  get tryAgain() {
    return t("jobs.cua.act.tryAgain");
  },
  get sending() {
    return t("jobs.cua.act.sending");
  },
  get settings() {
    return t("jobs.cua.act.settings");
  },
  get notNow() {
    return t("jobs.cua.act.notNow");
  },
};

/** What the thread is told by "Ask the agent to try again": the member's own message, sent as from the composer. */
export const TRY_AGAIN_TEXT = "Computer use is ready now. Please try that again.";

/** A permission row the panel lists: its wire name, its name, its words, the node's hint and whether the ask named it. */
export interface AccessRow {
  id: string;
  name: string;
  says: PermissionSays;
  detail: string;
  asked: boolean;
  /** The command its pill sends, where the machine can take it now. */
  press: AccessPress | null;
}

/** A permission's wire name as words: `screen_and_input` is "Screen and input". */
export const wireName = (name: string) => {
  const w = name.replace(/_/g, " ").trim();
  return w ? w[0]!.toUpperCase() + w.slice(1) : t("jobs.cua.permission");
};

/**
 * A row the kit's words do not name for this system (a Linux machine's, or one newer than this app): drawn plainly from
 * the wire, its `detail` as its line, with the state's word (P2-4). Never a macOS word.
 */
export function plainSays(p: Rec): PermissionSays {
  const st = s(p.state);
  const line = s(p.detail);
  const base = { line, text: "", steps: [] as string[] };
  if (st === "granted" || st === "not_applicable") return { ...base, word: CUA_WORDS.granted, stands: false, icon: "i-check" };
  if (st === "restart_required") return { ...base, word: CUA_WORDS.restart, stands: true, icon: "i-lock" };
  if (st === "not_found") return { ...base, word: CUA_WORDS.not_found, stands: p.required === true, icon: "i-minus" };
  if (st === "unavailable") return { ...base, word: t("jobs.cua.unavailable"), stands: p.required === true, icon: "i-minus" };
  if (st === "denied") return { ...base, word: p.required === true ? CUA_WORDS.needed : CUA_WORDS.not_granted, stands: p.required === true, icon: p.required === true ? "i-lock" : "i-minus" };
  return { ...base, word: CUA_WORDS.checking, stands: false, icon: "i-minus" };
}

/** The line under a row's own: the asked marker, then the node's hint where it says more than the row does. */
export const ASKED_LINE = (): string => t("jobs.cua.asked");

/** The command a permission row's pill sends. */
export type AccessPress = "node.cua_permission_open" | "node.cua_permission_request";

/**
 * The one press a permission's row offers, read from what the machine says it can do (its wire flags), never guessed
 * from the state's word: a grant the system has not asked for yet that the machine can raise is Allow. That is a row
 * the machine reports `asked: false` (macOS Automation before macOS has asked, `AutomationFact::NotAsked`: `denied`),
 * an optional row it has not settled at all, `unknown` with `can_request` (macOS Automation when System Events could
 * not be read, `AutomationFact::Unknown`, whose wire has no `asked` key), and Accessibility and Screen Recording while
 * the machine says it has not asked for them (`askFirst`). Else its settings pane where the machine can
 * open one (Automation macOS refused, `asked: true`); else Allow where it can ask (Wayland's screen and input, required:
 * `denied` with `can_request`; while `unknown` it reads Checking, with no `can_request`). None for a row
 * that is granted, or waits for a restart (the panel's Restart applies it). A required row in any state the kit reads
 * as not checked yet (`unknown`, or a state word newer than this app) has none either: it reads Checking, and the line
 * under the rows waits with it (#18807 Review 2 residual 2; CU 6.3).
 * The one rule for every permission row of computer use: the access panel's and Places' machine page (`permissionRow`).
 */
export function permissionPress(p: Rec): AccessPress | null {
  const ks = kitState(p.state);
  // Granted, or waiting for the restart the panel offers: nothing to press.
  if (ks === "granted" || ks === "restart") return null;
  // Required and not checked yet: it reads Checking, nothing to press yet.
  if (ks === "unknown" && p.required === true) return null;
  return askFirst(p);
}

/**
 * Ask, then open: the system's own question while the machine says it has not raised it; its settings after. On a fresh
 * Mac only asking puts Pill in System Settings' list, so opening it first shows a list Pill is not in, and opening it
 * over macOS's question hides that question. Once asked, macOS may show nothing again (Screen Recording's question comes
 * once), so what is left is its settings.
 *
 * A required permission of a machine that never says whether it asked (a node from before it did) opens its settings, as
 * it always has: asked again and again, macOS would show nothing from the second press on. An optional one not settled
 * (Automation) is still asked for.
 */
export function askFirst(p: Rec): AccessPress | null {
  const unasked = p.asked === false || (p.asked !== true && p.required !== true && kitState(p.state) === "unknown");
  if (p.can_request === true && unasked) return "node.cua_permission_request";
  if (p.can_open_settings === true) return "node.cua_permission_open";
  if (p.can_request === true) return "node.cua_permission_request";
  return null;
}

/** The pill a press is drawn as: its label, its name with the row's, and what it says once the machine took it. */
export function pressWords(press: AccessPress, name: string, m: Machine): Press {
  if (press === "node.cua_permission_request") return { label: t("jobs.cua.allow"), name: t("jobs.cua.allowNamed", { name }), after: t("jobs.cua.allowed") };
  // Only a Mac has System Settings: another system's pane is its settings, and no macOS word is said there.
  const after = t("jobs.cua.opened");
  if (isMac(m.os)) return { label: t("jobs.cua.openSystem"), name: t("jobs.cua.openSystemFor", { name }), after };
  return { label: t("jobs.cua.openSettings"), name: t("jobs.cua.openSettingsFor", { name }), after };
}

const isMac = (os: string) => /^mac/i.test(os.trim()) || os.trim().toLowerCase() === "darwin";

/** One permission row as the machine reports it: its wire name, its name, its words and the one press it offers. */
export interface PermissionRowSays {
  id: string;
  name: string;
  says: PermissionSays;
  press: AccessPress | null;
}

/**
 * One permission row of computer use, wherever it is drawn (the access panel here, Places' machine page): the words
 * are the kit's (`cuaSays`, else the row's own plainly, `plainSays`); the press is the machine's (`permissionPress`),
 * drawn in the press's own words (`pressWords`), never the kit's guess. A row that reads Checking offers no press
 * (#18634 Review 2, Minor 2). `on`: computer use is on.
 */
export function permissionRow(p: Rec, m: Machine, on = true): PermissionRowSays {
  const id = s(p.name);
  const kitId = KIT_ID[id] ?? id;
  const name = CUA_PERMISSIONS[kitId]?.name ?? wireName(id);
  const kit = cuaSays({ id: kitId, state: kitState(p.state) }, m, on) ?? plainSays(p);
  const { press: _guessed, ...words } = kit;
  const press = words.word === CUA_WORDS.checking ? null : permissionPress(p);
  // Where there is no switch to turn on (macOS 27.3), a row that can still be allowed says the steps instead; allowed
  // for some apps alone, the one thing left.
  const steps = !press ? [] : id === "accessibility" && m.some ? [allAppsLine(m.app ?? "")] : overrideSteps(id, m.macos, m.app ?? "");
  const says: PermissionSays = press ? { ...words, ...(steps.length ? { steps } : {}), press: pressWords(press, name, m) } : words;
  return { id, name, says, press };
}

/**
 * The rows the panel lists (CU 3.6, 6.1): every required permission the machine reports, then each the ask names, in
 * the machine's order. Optional ones the ask did not name are left to the machine's page. `on`: computer use is on.
 * Each is `permissionRow`'s.
 */
export function accessRows(n: Rec | null | undefined, extra: readonly string[], m: Machine, on = true): AccessRow[] {
  const out: AccessRow[] = [];
  const asked = new Set(extra);
  for (const p of reportedItems(n)) {
    const id = s(p.name);
    if (p.required !== true && !asked.has(id)) continue;
    const { name, says, press } = permissionRow(p, m, on);
    const hint = s(p.detail).trim();
    out.push({ id, name, says, detail: hint && hint !== says.line.trim() ? hint : "", asked: asked.has(id) && p.required !== true, press });
  }
  return out;
}

/**
 * The line under the rows' title (CU 6.3): only while a row opens System Settings, never for Allow alone. The app to
 * turn on, as the machine names it; with no name, where System Settings opens, and nothing on this computer. Not for a
 * row with steps of its own (macOS 27.3): there is nothing to turn on for it.
 */
export function accessLead(rows: ReadonlyArray<{ press: AccessPress | null; says?: PermissionSays }>, m: Machine, hostApp: string): string {
  if (!rows.some((r) => r.press === "node.cua_permission_open" && !r.says?.steps.length)) return "";
  const app = hostApp.trim();
  if (!app && m.here) return "";
  return leadLine(m, app || null);
}

/**
 * Whether a failed step brings the thread's recovery card (CU 3.6; the wire's `CuaErrorKind`, as Slice 6C locked it):
 * `missing_permission` (access is missing) and `disabled` (computer use was turned off on the machine) always;
 * `unavailable` (it did not start or stopped answering) only while the machine's own state has something to set up:
 * off, an error said, a grant waiting for a restart, or access missing. A machine with no driver has nothing to set up:
 * its step is an ordinary failed line. Read once, when the step fails: the card then stays for that step (`Thread.tsx`)
 * through Restart and Ready until it is dismissed.
 */
export function recoverable(errorKind: string, phase: CuaPhase): boolean {
  if (errorKind === "missing_permission" || errorKind === "disabled") return true;
  return errorKind === "unavailable" && (phase === "off" || phase === "driver_error" || phase === "restart" || phase === "needs");
}

/**
 * Whether a `computer_use` ask for the same machine, raised after the failed step (by its place in the transcript,
 * open or answered), takes the recovery card's place (6B + 6C ruling): the agent asked, so the ask's own panel is the
 * one the member sets it up in, never two panels for one machine.
 */
export function supersededByAsk(stepSeq: number, node: string, asks: ReadonlyArray<{ seq: number; ask: Rec | null | undefined }>): boolean {
  if (!node) return false;
  return asks.some(({ seq, ask }) => {
    if (!(seq > stepSeq) || !ask) return false;
    const parts = Array.isArray(ask.parts) ? (ask.parts as unknown[]).map(rec) : [];
    return parts.some((p) => s(rec(p.spec).kind) === "computer_use" && s(rec(p.spec).node) === node);
  });
}

/** A `computer_use` ask's machine, by its first part of that kind: what Inbox's row names. */
export function askMachineNode(ask: Rec | null | undefined): string {
  const parts = Array.isArray(ask?.parts) ? (ask!.parts as unknown[]).map(rec) : [];
  return s(rec(parts.find((p) => s(rec(p.spec).kind) === "computer_use")?.spec).node);
}

/** A `computer_use` ask's answer, in one line: the machine said it was ready, the member said so, or not now. */
export function cuaAnswerLine(answer: Rec | null | undefined): string {
  const v = rec(answer?.value);
  const kind = s(v.kind);
  if (kind === "yes") return s(answer?.through) === "computer_use_ready" ? t("jobs.cua.ready") : t("jobs.cua.answer.setUp");
  if (kind === "no") return t("jobs.cua.act.notNow");
  if (kind === "text") return s(v.text).split("\n").map((l) => l.trim()).filter(Boolean)[0] ?? t("jobs.cua.answer.answered");
  return t("jobs.cua.answer.answered");
}
