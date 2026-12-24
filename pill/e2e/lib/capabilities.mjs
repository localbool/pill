// What the build under test can do, read from the hub itself (`get commands`,
// `get reads`, `get status`), so a check for a slice that has not merged yet
// reports `skipped_pending_<slice>` and turns on by itself once it lands.
//
// The command names of slices that have not merged are guesses: each gate
// takes any of several names. When a slice lands under other names, add them
// here (one table), or name them at run time with PILL_E2E_CAPS_FILE (a JSON
// file of { "<gate>": { "anyOf": [...], "allOf": [...] } }) or force a gate on
// with PILL_E2E_ASSUME=<gate>,<gate>.

import { existsSync, readFileSync } from "node:fs";

/**
 * Each gate: the slice it waits for, and what in the hub proves it is there.
 * `allOf` groups are each satisfied by any one of their names.
 */
export const GATES = {
  // Present at dc7221646 already: the baseline every --fast run checks.
  core_record: { slice: "baseline", allOf: [["project.create"], ["thread.create"], ["thread.send"]] },
  playbooks: { slice: "baseline", allOf: [["playbook.create"], ["playbook.copy"]] },
  outcomes: { slice: "baseline", allOf: [["outcome.create"], ["item.file"], ["outcome.state", "outcome.move"]] },
  asks: { slice: "baseline", allOf: [["ask.raise"], ["ask.answer"]] },
  steer_interrupt: { slice: "baseline", allOf: [["thread.steer"], ["thread.interrupt"]] },
  queue_edit: { slice: "baseline", allOf: [["thread.queued_edit"], ["thread.queued_cancel"]] },
  compaction: { slice: "baseline", allOf: [["thread.compact"]] },
  peer_messages: { slice: "baseline", allOf: [["thread.ask_peer"], ["thread.answer_peer"]] },
  routines: { slice: "baseline", allOf: [["routine.create"], ["routine.run_now", "routine.test"]] },
  local_node: { slice: "baseline", allOf: [["hub.local_node"]] },
  hub_move: { slice: "baseline", allOf: [["workspace.move_hub"], ["workspace.set_hub_node"]] },
  // A routine on an event (`when: { kind: "on", event }`) is a shape routine.create takes already.
  event_routines: { slice: "baseline", allOf: [["routine.create"], ["routine.run_now"]] },
  // Channels with a plugin, contacts and sends: channel.received comes in through the hub's webhook (hub.channel_received).
  channels: { slice: "baseline", allOf: [["plugin.install"], ["channel.add"], ["channel.send"], ["contact.add"]] },
  // Pages and their versions. note.add is in dc7221646's registry but refused as not built yet
  // (record NOT_YET): notes on a page come with Slice F's comments.
  pages: { slice: "baseline", allOf: [["page.create"], ["page.add_version"]] },

  // Slice C: upgrades, durability, hot reload.
  wire_version: { slice: "c1", status: ["wire_version", "wire"] },
  schema_version: { slice: "c1", status: ["schema_version", "migrations", "user_version"] },
  hot_reload: { slice: "c2", allOf: [["hub.reload", "hub.drain", "node.drain", "node.reload", "workspace.reload"]] },
  durable_steer: { slice: "c2", allOf: [["thread.steer"]], status: ["drain", "draining", "reload"] },

  // Slice D: first-install and hub mobility.
  mobility: {
    slice: "d",
    allOf: [
      ["node.set_default", "workspace.set_default_node", "workspace.default_node"],
      ["node.stop", "node.pause", "node.turn_off", "node.disable", "hub.local_node_stop", "workspace.local_node"],
    ],
  },

  // Slice E: Assistant lines, attachments, routines on events.
  // Gated only on Slice E's rename: channels and contacts exist at baseline (the channels gate).
  lines: { slice: "e", allOf: [["line.add", "line.create"]] },
  attachments: { slice: "e", allOf: [["attachment.upload", "attachment.add", "file.attach", "thread.attach"]] },
  // Slice E's additions to routines on events (a webhook trigger of their own).
  webhook_routines: { slice: "e", allOf: [["routine.webhook", "routine.on_event", "routine.set_trigger"]] },

  // Slice F: reference-card primitives.
  comments: { slice: "f", allOf: [["comment.add", "comment.create", "note.anchor"]] },
  terminal: { slice: "f", allOf: [["terminal.open", "terminal.run", "command_block.run"]] },
  fanout: { slice: "f", allOf: [["thread.fan_out", "thread.spawn", "worker.spawn", "worktree.create"]] },
  edit_rerun: { slice: "f", allOf: [["thread.edit", "thread.rerun", "thread.edit_rerun"]] },
  html_view: { slice: "f", allOf: [["page.view", "html_view.create", "view.create"]] },
};

function loadOverrides(env) {
  const file = env.PILL_E2E_CAPS_FILE;
  if (!file || !existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

/**
 * @param {{ commands: string[], reads?: string[], status?: object }} seen what the hub says
 * @param {Record<string,string|undefined>} env
 */
export function detectCapabilities(seen, env = process.env) {
  const names = new Set([...(seen.commands ?? []), ...(seen.reads ?? [])]);
  const status = seen.status ?? {};
  const gates = { ...GATES, ...loadOverrides(env) };
  const assumed = new Set(String(env.PILL_E2E_ASSUME ?? "").split(",").map((s) => s.trim()).filter(Boolean));
  const out = {};
  for (const [gate, g] of Object.entries(gates)) {
    if (assumed.has(gate)) {
      out[gate] = { slice: g.slice, present: true, via: "PILL_E2E_ASSUME" };
      continue;
    }
    const groups = [...(g.allOf ?? []), ...(g.anyOf ? [g.anyOf] : [])];
    const missing = groups.filter((grp) => !grp.some((n) => names.has(n)));
    const statusOk = !g.status || g.status.some((k) => k in status);
    const present = (groups.length > 0 || !!g.status) && missing.length === 0 && statusOk;
    out[gate] = { slice: g.slice, present, ...(present ? {} : { missing: missing.map((m) => m.join("|")).concat(statusOk ? [] : [`status:${g.status.join("|")}`]) }) };
  }
  return out;
}

/** The status a check gets when its gate is not there yet. */
export function pendingStatus(cap) {
  return `skipped_pending_slice_${cap?.slice ?? "unknown"}`;
}

/** Reads the hub's lists and status and judges every gate. */
export async function probeHub(hub, env = process.env) {
  const [commands, reads, status] = await Promise.all([hub.commandList(), hub.readList(), hub.get("status")]);
  return { commands, reads, status: status?.result ?? {}, caps: detectCapabilities({ commands, reads, status: status?.result ?? {} }, env) };
}
