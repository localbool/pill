// Whether a plugin of the member's own is let in by its machine when a call comes from elsewhere, and if not, why: its
// page, Approve's confirm, Add custom plugin (PluginDetail.tsx, AddPlugin.tsx) and an ask to add or approve one
// (`asks/PluginAsk.tsx`) all say it, so it stands apart from the page.

import { hostBlocked, hostConnected, nodeCapabilities, sandboxesIntegrations } from "./api";
import type { ShutWhy } from "./Detail";
import type { Machine, PluginRow } from "./types";

/**
 * Whether a call from elsewhere needs its machine to hold it in its own sandbox (Ruling 42), as the hub holds it: a
 * tool's run from another machine always is (`proxied`). An MCP server is not gated here: one its manifest keeps to its
 * own machine (Dia) runs unconfined for whoever its owner lets in, and the hub takes the owner's word on either.
 */
export const pluginNeedsSandbox = (p: Pick<PluginRow, "runs">): boolean => p.runs?.mode !== "stdio_mcp";

/**
 * Whether a call from elsewhere lets it in on its machine, as the hub decides it: a machine that is gone (no longer
 * listed, once the machines have come) never does, whatever its mode (m4); then a tool's waits on that machine's
 * sandbox (Ruling 42), and an MCP server's does not.
 */
export function pluginLetsIn(p: Pick<PluginRow, "runs">, node: string, machines: readonly Pick<Machine, "id">[], loaded: boolean, sandboxes: (node: string, offline: boolean) => boolean | undefined): boolean {
  if (loaded && !machines.some((m) => m.id === node)) return false;
  return !pluginNeedsSandbox(p) || sandboxes(node, p.runs?.offline === true) === true;
}

/** Why a call from elsewhere is let in on its machine by nothing the owner says (`pluginLetsIn`), or undefined where it is let in. */
export function pluginShut(p: Pick<PluginRow, "runs">, node: string, machines: readonly Machine[], loaded: boolean): ShutWhy | undefined {
  if (pluginLetsIn(p, node, machines, loaded, sandboxesIntegrations)) return undefined;
  const m = machines.find((x) => x.id === node);
  return !m && loaded ? "gone" : hostBlocked(nodeCapabilities(node), hostConnected(m));
}
