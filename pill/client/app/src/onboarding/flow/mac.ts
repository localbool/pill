// The Permissions step's rules: whether it is in the guide, its rows and how each stands. Only where Pill runs on the
// Mac in front of the person, in an app of Pill's own: anywhere else the guide has no such step and no word of macOS.
// Pure, so the tests read it with no page.

import { askFirst, kitState, reportedItems, someAppsOnly } from "../../cua/access";
import type { AccessPress } from "../../cua/access";
import type { MacPermission } from "../../kit/permission";
import type { PermissionState } from "../../platform/types";
import { t } from "../../i18n/t";
import "../../i18n/catalogs/en/onboarding";

type Rec = Record<string, unknown>;
const s = (v: unknown): string => (typeof v === "string" ? v : "");
const rec = (v: unknown): Rec => (v && typeof v === "object" ? (v as Rec) : {});

/** Whether a browser says it is on a Mac. An iPad says so too, and has a touch screen: no Mac does. */
export function onMac(nav: { platform?: string; maxTouchPoints?: number } | undefined): boolean {
  return /^mac/i.test(nav?.platform ?? "") && !(Number(nav?.maxTouchPoints ?? 0) > 0);
}

/** What says whether the step is there. `undefined`: not known yet. */
export interface MacFacts {
  /** The hub offers the rebuilt guide and this step. */
  offered: boolean | undefined;
  /** This page is the hub's own computer's (`hubIsThisComputer`), and that computer's browser says it is a Mac (`onMac`). */
  here: boolean;
  mac: boolean;
  /** The hub's own machine (`local_node`), "" for none, and its row, null for none. */
  localNode: string | undefined;
  node: Rec | null | undefined;
  /** This app's notification permission; null in a browser, whose notifications are its own. */
  push: PermissionState | null | undefined;
}

/** How a row stands. `some`: allowed for some apps alone. `refused`: macOS was answered no, and does not ask again. */
export type MacState = "on" | "some" | "off" | "refused" | "checking";
export interface MacRow {
  id: MacPermission;
  state: MacState;
  /** The machine's own hint (a stale entry in System Settings), "" when it has none. */
  hint: string;
  /** macOS was asked for it before, as the machine says. */
  asked: boolean;
  /** What a press sends; `notify` asks from this app. Null: nothing can be pressed. */
  press: AccessPress | "notify" | null;
}

/** Whether a machine has looked at its permissions: one that has just started reports none until its first look ends. */
const looked = (n: Rec | null | undefined): boolean => rec(rec(n?.computer_use).permissions).checked_at != null && reportedItems(n).length > 0;

/**
 * The machine as it last said how its permissions stand: a report from before its first look (it has just started) says
 * nothing of them, so what it said before stands, and its row gone for a moment takes nothing away. The member's own
 * settings on it are always as they are now.
 */
export function lastSaid(was: Rec | null | undefined, now: Rec | null | undefined): Rec | null | undefined {
  if (!was || !looked(was)) return now;
  if (!now) return was;
  return looked(now) || s(now.id) !== s(was.id) ? now : { ...now, computer_use: was.computer_use };
}

/** The rows of a Mac, easiest first and broadest last. */
export function macRows(node: Rec | null | undefined, push: PermissionState | null | undefined): MacRow[] {
  const out: MacRow[] = [];
  if (push) out.push({ id: "notifications", state: push === "granted" ? "on" : push === "denied" ? "refused" : "off", hint: "", asked: false, press: push === "prompt" ? "notify" : null });
  // Two are for computer use alone: turned off, or with no driver on this Mac, neither would do anything.
  const uses = rec(node?.cua).enabled !== false && rec(node?.computer_use).available === true;
  const items = reportedItems(node);
  for (const id of ["screen_recording", "accessibility", "full_disk_access"] as const) {
    const p = items.find((x) => s(x.name) === id);
    if (!p || (id !== "full_disk_access" && !uses)) continue;
    const ks = kitState(p.state);
    const some = id === "accessibility" && ks === "denied" && someAppsOnly(node);
    // Waiting for computer use to start again is on: the person has done their part, and the machine does the rest.
    const state: MacState = ks === "granted" || ks === "restart" ? "on" : some ? "some" : ks === "unknown" ? "checking" : "off";
    out.push({ id, state, hint: state === "off" ? s(p.detail).trim() : "", asked: p.asked === true, press: state === "on" ? null : askFirst(p) });
  }
  return out;
}

/**
 * Whether the step is in the guide: undefined until everything that says so has come in. What can be told at once is:
 * off a Mac it is never waited for.
 */
export function listed(f: MacFacts): boolean | undefined {
  if (!f.here || !f.mac || f.offered === false) return false;
  if (f.offered === undefined || f.localNode === undefined) return undefined;
  if (!f.localNode) return false;
  if (f.node === undefined) return undefined;
  if (!f.node || !/^mac/i.test(s(f.node.os).trim())) return false;
  const cu = rec(f.node.computer_use);
  if (!looked(f.node)) return undefined;
  // From a terminal, macOS would give the permission to the terminal, and so to everything run in it.
  if (!s(cu.host_bundle_id).startsWith("dev.pill.")) return false;
  if (f.push === undefined) return undefined;
  return macRows(f.node, f.push).length >= 2;
}

/**
 * Listed, as this visit keeps it: the first answer stands, so the step never comes or goes under the person. Still not
 * known as Connect is left behind (`past`), it is no: it would come in where they have been already.
 */
export const latched = (was: boolean | undefined, now: boolean | undefined, past: boolean): boolean | undefined => was ?? now ?? (past ? false : undefined);

/** How many are allowed, some apps alone counted in, of how many. */
export const allowedOf = (rows: readonly MacRow[]): { on: number; of: number } => ({ on: rows.filter((r) => r.state === "on" || r.state === "some").length, of: rows.length });

/** Ready's words for them; "" while none is. */
export function allowedWords(rows: readonly MacRow[]): string {
  const { on, of } = allowedOf(rows);
  return !on ? "" : on === of ? t("onboarding.mac.all") : t("onboarding.mac.allowed", { n: on, of });
}
