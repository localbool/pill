// A notice's project, as every list of notices files it: the one it names, else that of the thread that posted it. One
// rule for the Inbox (its marks, a project's own Inbox, `NeedsYou.tsx`) and an overview's Notices (`glance/Glance.tsx`),
// so a notice a thread posted without naming its project is listed in that project's overview as in its Inbox.

import { createMemo } from "solid-js";
import type { Accessor } from "solid-js";
import type { Row } from "@pill/sync";
import { useRowsOf } from "../sync";

const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** The thread that posted a notice, if a thread did. */
export function posterOf(n: Row): string {
  return text((n.from as Row | undefined)?.thread);
}

/** The posting threads of these notices, each once, in their order. */
export function postersOf(notices: readonly Row[]): string[] {
  return [...new Set(notices.map(posterOf).filter(Boolean))];
}

/** A notice's project: the one it names, else its posting thread's (`threadProject`), else none (Home's). */
export function noticeProjectOf(n: Row, threadProject: ReadonlyMap<string, string>): string {
  return text(n.project) || threadProject.get(posterOf(n)) || "";
}

/**
 * `noticeProjectOf` for these notices, their posting threads read from the device's copy (`projectOf`), and whether
 * every one of those threads is in it yet (`postersIn`).
 */
export function useNoticeProject(notices: Accessor<readonly Row[]>): { projectOf: (n: Row) => string; postersIn: () => boolean } {
  const keys = createMemo(() => postersOf(notices()), { equals: (a, b) => a.length === b.length && a.every((k, i) => k === b[i]) });
  const posters = useRowsOf("thread", keys);
  const threadProject = createMemo(() => new Map(posters().map((t) => [text(t.id), text(t.project)])));
  return { projectOf: (n) => noticeProjectOf(n, threadProject()), postersIn: () => posters().length >= keys().length };
}
