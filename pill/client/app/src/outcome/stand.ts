// Where a task stands, as an outcome's page groups it and a project's page counts it. Apart from `Outcome.tsx` because
// that screen is a chunk of its own, and a project's page is on the first screen's path. Pure.

import type { Row } from "@pill/sync";
import { str } from "../ui";

export type Stand = "you" | "moving" | "waiting" | "stuck" | "next";

export const holder = (i: Row) => (i.holder ?? {}) as Row;
export const openWaits = (i: Row) => ((i.waits_on as Row[] | undefined) ?? []).filter((w) => !w.resolved);

export function stand(i: Row, me: string | null): Stand {
  if (i.stuck) return "stuck";
  if (openWaits(i).length || ["outside", "system", "time"].includes(str(holder(i).kind))) return "waiting";
  if (i.claim) return "moving";
  const h = holder(i);
  if (h.kind === "member" && (!me || h.member === me)) return "you";
  return "next";
}
