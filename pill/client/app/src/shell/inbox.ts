// The Inbox's count (UNIFIED_SPEC 7.4; ruling 7), one rule for every place that shows it: the sidebar's row, a rail
// project's mark, and the phone's dock. An ask raised in a thread that started on
// a channel is settled on that channel, so it is never counted, as the Inbox never lists it (the same test as the
// Inbox's own `fromChannel`). An integration's access request (Integrations 8.2) is an ask of its own row kind
// (`integration_access_request`): every open one is counted with the asks, under its place's project, as the Inbox
// lists it. The notices the Inbox also counts join here once their list is shared (gap `notices`).
// Pure: the shell hands it the model's open asks and the open access requests.

import type { Row } from "@pill/sync";

const s = (v: unknown): string => (typeof v === "string" ? v : "");

/** Whether an ask's thread started on a channel (`origin.kind` is `channel`): such an ask is in no list and no count. */
export function askFromChannel(thread: Row | null | undefined): boolean {
  const origin = thread?.origin as Row | null | undefined;
  return !!origin && typeof origin === "object" && origin.kind === "channel";
}

/** The Inbox's counts: in all, and by project (`""` for Home, outside any project). */
export interface InboxCounts {
  total: number;
  by: Map<string, number>;
}

/** An access request's project: its place's, or `""` for Personal & Home. */
export function requestProject(r: Row): string {
  const place = r.place as Row | null | undefined;
  return place && typeof place === "object" && place.kind === "project" ? s(place.project) : "";
}

/** Whether an access request still waits for an answer. */
export const requestOpen = (r: Row): boolean => (r.state ?? "open") !== "answered";

/**
 * Counts what the Inbox lists: every open ask but those from a channel's thread, and every open integration access
 * request.
 */
export function inboxCounts(asks: readonly Row[], threads: ReadonlyMap<string, Row>, projectOf: (ask: Row) => string, requests: readonly Row[] = []): InboxCounts {
  const by = new Map<string, number>();
  let total = 0;
  const add = (p: string) => {
    total++;
    by.set(p, (by.get(p) ?? 0) + 1);
  };
  for (const a of asks) {
    if (askFromChannel(threads.get(s(a.thread)))) continue;
    add(projectOf(a));
  }
  for (const r of requests) if (requestOpen(r)) add(requestProject(r));
  return { total, by };
}

/** The count for a place: a project's own, or everything at Home. */
export function inboxCountAt(counts: InboxCounts, project: string | null | undefined): number {
  return project ? (counts.by.get(project) ?? 0) : counts.total;
}
