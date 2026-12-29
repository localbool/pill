// What a member does to a View or a pinned Deliverable, as the hub's commands (Sidebar Pages S4): pin a suggestion,
// hide one from the sidebar, rename it and give it an icon, move it to another sidebar, reorder it, roll it back to a
// kept version, delete it, pin a Deliverable or a file from Files, and unpin it. Each resolves with what the hub said:
// `ok`, or the reason it refused, in the app's own words (never the hub's text, never an id).
//
// The record's words are kept inside: "Hide from sidebar" is `sidebar_page.archive`, "Pin to sidebar" for a suggestion
// or a hidden View is `sidebar_page.unarchive`, a reorder is `sidebar_page.update_meta` with `before` or `after`.
// Unpinning a Deliverable deletes the pin's own row alone (`sidebar_page.delete`): never the Deliverable, never its file.
// A Wiki doc is pinned to its own project's sidebar alone (`wiki_page`), and unpinned the same way: never the doc, and
// never its prompt pin (`wiki.pin`, "Pin to top of Wiki").

import { ULID_BODY } from "../ids";
import { send } from "../sync";
import { plainWords } from "../shell/refusals";
import type { ViewAction, ViewOwnIcon } from "./model";
import "../i18n/catalogs/en/viewRows";
import { t } from "../i18n/t";

export type Done = { ok: true; output?: unknown } | { ok: false; why: string };

/** A command sent, and what came of it in plain words. */
export async function act(name: string, args: Record<string, unknown>, fallback = t("viewRows.act.thatDidNotGoThroughTry")): Promise<Done> {
  try {
    const a = (await send(name, args).answer) as { ok: boolean; reason?: unknown; output?: unknown };
    if (a.ok) return { ok: true, output: a.output };
    return { ok: false, why: plainWords(a.reason, fallback) };
  } catch {
    return { ok: false, why: fallback };
  }
}

/** The first id of a kind in what a command answered (`del_…`, `spg_…`), wherever it sits in the output. */
export function idIn(output: unknown, prefix: string): string | null {
  let text = "";
  try {
    text = JSON.stringify(output ?? null);
  } catch {
    return null;
  }
  const m = new RegExp(`"(${prefix}_${ULID_BODY})"`).exec(text);
  return m ? m[1]! : null;
}

/**
 * The address a View or a pin has after a command that may give it a new one (Move to…: the hub gives a pin moved to
 * Home or another project an opaque `del-…` slug, S7-f): the slug its answer names (`Output::SidebarPage`), else null.
 */
export function slugIn(output: unknown): string | null {
  const o = output && typeof output === "object" ? (output as { kind?: unknown; slug?: unknown }) : null;
  return o && typeof o.slug === "string" && o.slug ? o.slug : null;
}

/** Where a View or a pin goes: a project's sidebar, or Home's. */
export const scopeArgs = (project: string | null): Record<string, unknown> => (project ? { project } : { home: true });

export const pinView = (page: string) => act("sidebar_page.unarchive", { page });
export const hideView = (page: string) => act("sidebar_page.archive", { page });
export const deleteView = (page: string) => act("sidebar_page.delete", { page });
export const revertView = (page: string, version?: number) => act("sidebar_page.revert", { page, ...(version ? { version } : {}) });
/**
 * The owner's yes to an action as it was `shown`: its script, machine and secrets (`closure_sha256`) and its schedule,
 * which the closure leaves out. The record refuses it once the View has another of that name, so a yes that arrives late
 * approves nothing the owner did not see. Pass the action drawn, never one read anew at the press.
 */
export const approveAction = (page: string, shown: Pick<ViewAction, "name" | "closure_sha256" | "schedule_ms">) =>
  act("sidebar_page.action_approve", { page, action: shown.name, expected_closure_sha256: shown.closure_sha256, expected_schedule_ms: shown.schedule_ms });
export const renameView = (page: string, patch: { title?: string; icon?: string; custom_icon?: ViewOwnIcon | { kind: "none" } }) => act("sidebar_page.update_meta", { page, ...patch });
export const moveView = (page: string, project: string | null) => act("sidebar_page.update_meta", { page, ...scopeArgs(project) });
export const reorderView = (step: { page: string; before?: string; after?: string }) => act("sidebar_page.update_meta", step);

/** A Deliverable pinned to a sidebar: the hub keeps one pin per sidebar, so a second pin of it answers the first. */
export async function pinDeliverable(deliverable: string, project: string | null, title?: string): Promise<Done> {
  return act("sidebar_page.upsert", { deliverable, ...scopeArgs(project), ...(title ? { title } : {}) }, t("viewRows.act.couldNotPinItToThe"));
}

/** A project's Wiki doc pinned to that project's sidebar: one pin per doc, so a second pin of it answers the first. */
export async function pinWikiDoc(wikiPage: string, project: string): Promise<Done> {
  return act("sidebar_page.upsert", { wiki_page: wikiPage, project }, t("viewRows.act.couldNotPinItToThe"));
}

/** Unpinned: the pin's own row deleted. The Deliverable (or Wiki doc) and its file stay as they are. */
export const unpinDeliverable = (page: string) => act("sidebar_page.delete", { page }, t("viewRows.act.couldNotUnpinItTryAgain"));

/**
 * A file from Files pinned to a sidebar: registered as a Deliverable first (the hub answers the one it keeps for the
 * same file, so this is safe to do again), then pinned live (`head_revision: None`: its bytes read as they are now).
 */
export async function pinFile(file: { node: string; path: string; name: string; media_type: string }, project: string | null): Promise<Done & { deliverable?: string }> {
  const reg = await act(
    "deliverable.register",
    { ...(project ? { project } : {}), name: file.name, media_type: file.media_type || "application/octet-stream", source: { kind: "node", node: file.node, path: file.path } },
    t("viewRows.act.couldNotPinThisFileTry"),
  );
  if (!reg.ok) return reg;
  const deliverable = idIn(reg.output, "del");
  if (!deliverable) return { ok: false, why: t("viewRows.act.couldNotPinThisFileTry") };
  const pin = await pinDeliverable(deliverable, project);
  return pin.ok ? { ...pin, deliverable } : pin;
}

/** A version that ran and said it was ready, told once (the record keeps its last good version). */
export const readyAck = (page: string, version: number) => act("sidebar_page.ready_ack", { page, version });

/** What went wrong in a View where it ran, for its agent to read (`sidebar_page_diagnostics`). */
export const reportError = (page: string, version: number, e: { source: "runtime" | "ready_timeout"; message: string; stack?: string; console?: string[] }) =>
  act("sidebar_page.report_error", { page, version, source: e.source, message: e.message.slice(0, 3900), ...(e.stack ? { stack: e.stack.slice(0, 3900) } : {}), ...(e.console?.length ? { console: e.console.slice(-50).map((l) => l.slice(0, 500)) } : {}) });
