// The icon a thread's action line leads with when it used an integration: the integration's own (a built-in's from
// `icons.gen.ts`, a custom plugin's from its `icon_svg`), in place of the plug every integration action shares. Read
// from what the node said the action used (`integration`), else, for a transcript from before it said so, from the
// action's tool (`mcp:<server>:<tool>`, a harness's `mcp__<server>__<tool>`, a trace's `<server>: <tool>`, AppDrop's own
// `integration_appdrop_*`). Null when there is none to show (no integration, a server added by hand, a plugin with no
// icon or one refused): the line keeps the icon it always had.

import { INTEGRATION_ICONS } from "../settings/integrations/icons.gen";
import { parsePluginIcon } from "../settings/integrations/iconParse";
import type { PluginIconDef } from "../settings/integrations/iconParse";

/** What an action line knows of what it did. */
export interface IconTarget {
  integration?: string | null;
  toolId?: string | null;
}

/**
 * The kept icon (`icon_svg`) of the first of the member's plugins whose id `matches`: undefined when none matches or it
 * has no icon.
 */
export type PluginIconOf = (matches: (id: string) => boolean) => string | undefined;

/**
 * A plugin's tool server name as the hub gives it (`mcp_proxy.rs` `whole_integration_server_name`): lowercase, anything
 * but a letter, a digit, `-` or `_` made `-`, leading `-`/`_` dropped (`com.example.desk` → `com-example-desk`).
 */
export function serverNameOf(id: string): string {
  return id
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-")
    .replace(/^[-_]+/, "");
}

/** Two server names alike, a harness's `_` read as `-` (some allow no `-`). */
const sameServer = (a: string, b: string) => a.replace(/_/g, "-") === b.replace(/_/g, "-");

/** A built-in's manifest id puts `dev.pill.` before its catalog id. */
const BUILT_IN_PREFIX = "dev.pill.";
/** The tool servers that are no integration of their own: Pill's tools and computer use. */
const NOT_INTEGRATIONS = new Set(["pill", "pill_cua", "zeron"]);

/** The built-ins' ids with their `-` and `_` taken out (`betterstack` → `better-stack`), built once. */
let compact: Map<string, string> | null = null;
const squash = (id: string) => id.replace(/[-_]/g, "");
function compactIds(): Map<string, string> {
  if (!compact) {
    compact = new Map();
    for (const id of Object.keys(INTEGRATION_ICONS)) compact.set(squash(id), id);
  }
  return compact;
}

/** An integration's icon by its id as the node said it: a built-in's catalog id (its `dev.pill.` off) or a plugin's. */
function byId(said: string, pluginIcon: PluginIconOf): PluginIconDef | null {
  const raw = said.trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  const id = lower.startsWith(BUILT_IN_PREFIX) ? lower.slice(BUILT_IN_PREFIX.length) : lower;
  const built = Object.hasOwn(INTEGRATION_ICONS, id) ? INTEGRATION_ICONS[id] : undefined;
  if (built) return built;
  return parsePluginIcon(pluginIcon((plugin) => plugin.toLowerCase() === lower));
}

/**
 * A tool server's name as a transcript from before kept it: a built-in by name (any case, `_` or `-`, a profile's
 * `_<name>` after it), or a plugin by the server name the hub gives it (`com-example-desk`, `com_example_desk`, a
 * profile's after it).
 */
function byServer(server: string, pluginIcon: PluginIconOf): PluginIconDef | null {
  const name = server.trim().toLowerCase();
  if (!name || NOT_INTEGRATIONS.has(name)) return null;
  const ids = compactIds();
  // `better-stack`, `better_stack`, `betterstack`; then `stripe_live` → `stripe` (a profile's server), one part at a time.
  const tries: string[] = [];
  for (let at = name; at; at = at.includes("_") ? at.slice(0, at.lastIndexOf("_")) : "") tries.push(at);
  for (const at of tries) {
    const built = Object.hasOwn(INTEGRATION_ICONS, at) ? at : ids.get(squash(at));
    if (built) return INTEGRATION_ICONS[built] ?? null;
  }
  for (const at of tries) {
    const svg = pluginIcon((plugin) => plugin.toLowerCase() === at || sameServer(serverNameOf(plugin), at));
    if (svg !== undefined) return parsePluginIcon(svg);
  }
  return null;
}

/** The tool server a tool's id names, when it names one: `mcp:<server>:<tool>`, `mcp__<server>__<tool>`, `<server>: <tool>`. */
export function serverOf(toolId: string): string | null {
  const t = toolId.trim();
  const colon = /^mcp:([^:\s]+):\S/.exec(t);
  if (colon) return colon[1] ?? null;
  const under = /^mcp__(.+?)__\S/.exec(t);
  if (under) return under[1] ?? null;
  const said = /^([A-Za-z0-9][\w.-]*): \S/.exec(t);
  return said ? (said[1] ?? null) : null;
}

/**
 * The icon an action line leads with for the integration it used, or null to keep its own. `item.integration` first
 * (what the node said); else, for a transcript from before, its tool. `pluginIcon` is asked only for a custom plugin.
 */
export function resolveActionIntegrationIcon(item: IconTarget, pluginIcon: PluginIconOf): PluginIconDef | null {
  if (typeof item.integration === "string" && item.integration.trim()) return byId(item.integration, pluginIcon);
  const tool = typeof item.toolId === "string" ? item.toolId.trim() : "";
  if (!tool) return null;
  const bare = tool.replace(/^(?:mcp__pill__|pill[._:])/, "");
  if (bare.startsWith("integration_appdrop_")) return INTEGRATION_ICONS.appdrop ?? null;
  const server = serverOf(tool);
  return server ? byServer(server, pluginIcon) : null;
}
