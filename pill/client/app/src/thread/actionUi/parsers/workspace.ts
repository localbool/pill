// What Pill itself did: a board post, a job started.

import type { ActionPresentation, Fact } from "../types";
import { W } from "../words";
import { bag, jsonOf, labelOf, word } from "./universal";
import type { ToolCall } from "./universal";

type Shown = Omit<ActionPresentation, "raw">;

/** The number a post was given, out of the hub's answer. */
function seqOf(output: string): string {
  const b = bag(jsonOf(output));
  const row = bag(b?.output) ?? b;
  return word(row?.seq) || word(bag(row?.row)?.seq) || (/#(\d+)/.exec(output)?.[1] ?? "");
}

export function boardPost(call: ToolCall, output: string): Shown | null {
  if (call.tool !== "board_post" && call.tool !== "board_reply") return null;
  const body = word(call.args.body);
  const channel = word(call.args.channel);
  if (!body) return null;
  const seq = seqOf(output);
  const under = word(call.args.thread);
  const labels: Fact[] = Object.entries(bag(call.args.labels) ?? {}).flatMap(([k, v]) => (word(v) ? [{ k: labelOf(k), v: word(v) }] : []));
  return {
    chip: seq ? { count: `#${seq}` } : null,
    subject: seq ? { text: `#${seq}` } : null,
    facts: [...(channel ? [{ k: "Channel", v: channel, once: true }] : under ? [{ k: "Under", v: `#${under}` }] : []), ...labels],
    sections: [{ kind: "words", body }],
  };
}

export function jobStart(call: ToolCall, state: string): Shown | null {
  if (call.tool !== "job_start") return null;
  const command = word(call.args.command);
  const box = bag(call.args.sandbox);
  if (!command) return null;
  const size = word(box?.size);
  const node = word(call.args.node);
  const where: Fact[] = box ? [{ k: "Sandbox", v: size || "New" }] : node ? [{ k: "Machine", v: node }] : [];
  const folder = word(box?.folder) || word(call.args.folder);
  return {
    chip: size ? { target: W.sandbox(size) } : node ? { target: node } : null,
    subject: null,
    facts: [...where, ...(folder ? [{ k: "Folder", v: folder, mono: true }] : [])],
    // The job's own row says how it ends: NA-2 reads it live. Here, only what the call's answer said.
    status: state === "done" ? W.started : undefined,
    sections: [{ kind: "console", command, output: "" }],
  };
}
