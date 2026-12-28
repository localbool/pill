// A new project's setup discussion with nothing to run on yet: the hub holds its opening (the runner's
// `setup_waits_for_a_model`) until a model, a harness or an account gives it something, and then starts it by itself. Its
// row, the thread's head and the strip over the composer (`NoModel`) all read it here. Pure, for the tests with no page.

import type { Row } from "@pill/sync";

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Whether a queued message (by its id) is the hub's opening of a setup discussion (`PROJECT_SETUP_OPENING`). */
export const isSetupOpening = (qid: unknown): boolean => str(qid).startsWith("setup:");

/** Whether `row` is a setup discussion at rest on its opening alone: no turn had, none asked for. */
export function setupUnbegun(row: Row | null | undefined): boolean {
  const queued = (row?.queued as Row[] | undefined) ?? [];
  return row?.project_setup === true && !row.last_turn && !row.turn && row.state !== "running" && row.state !== "queued" && row.state !== "archived" && queued.length === 1 && isSetupOpening(queued[0]!.id);
}

/**
 * Whether it waits for something to run on: neither it nor its `role` (Hive; undefined while not read, which waits for
 * nothing) names any, new work starts on nothing (`start`), and the hub has no harness of its own (`bare`). One that has a
 * model and waits for room says so as any thread does.
 */
export function setupWaits(row: Row | null | undefined, role: Row | null | undefined, start: { model: unknown; bare: boolean }): boolean {
  return setupUnbegun(row) && !!role && ![row, role].some((r) => !!str(r?.model) || !!str(r?.harness)) && !start.model && !start.bare;
}

export const SETUP_WAITING = "Project setup waiting";
