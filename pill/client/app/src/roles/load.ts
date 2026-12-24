// A project's roles with how full each is, live from the device's copy: what the Roles page and the sidebar's Roles
// row both read.

import { createMemo } from "solid-js";
import type { Accessor } from "solid-js";
import type { Row } from "@pill/sync";
import { useRows } from "../sync";
import { cap, str } from "../ui";
import { roleLoads, starved } from "./capacity";
import type { RoleLoad, Starved } from "./capacity";

/** A project's own roles, oldest first (the workspace's built-in ones are not a project's). */
export function useProjectRoles(project: () => string | null): Accessor<Row[]> {
  const roles = useRows("role", () => ({ kind: "role", order: [{ field: "created_rev" }] }));
  return createMemo(() => {
    const p = project();
    return p ? roles().filter((r) => ((r.scope as Row | undefined)?.project ?? null) === p && !r.built_in) : [];
  });
}

/** Each of a project's roles' load, by role id, and what the sidebar says when any is starved. */
export function useRoleLoads(project: () => string | null, roles: Accessor<Row[]>): { loads: Accessor<Map<string, RoleLoad>>; starved: Accessor<Starved> } {
  const running = useRows("thread", () => (project() ? { kind: "thread", where: { project: project(), state: "running" } } : null));
  const queued = useRows("queue_entry", () => (project() ? { kind: "queue_entry", where: { "waits_for.kind": "role" } } : null));
  const loads = createMemo(() => roleLoads(roles(), running(), queued()));
  return { loads, starved: createMemo(() => starved(roles(), loads(), (r) => cap(str(r.name)))) };
}
