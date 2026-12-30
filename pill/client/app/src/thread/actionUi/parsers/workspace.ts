// What Pill itself did: a board post, a job started.

import type { ActionPresentation, Fact } from "../types";
import { say } from "../words";
import { bag, isSayable, jsonOf, labelOf, word } from "./universal";
import type { ToolCall } from "./universal";

type Shown = Omit<ActionPresentation, "raw">;

/** The number a post was given, out of the hub's answer (`{ output: { kind: "board", board: { seq } } }`); never one its words only mention. */
function seqOf(output: string): string {
  const b = bag(jsonOf(output));
  const given = bag(b?.output) ?? b;
  const seq = (bag(given?.board) ?? given)?.seq;
  return typeof seq === "number" && Number.isSafeInteger(seq) && seq > 0 ? String(seq) : "";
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
    facts: [...(channel ? [{ k: say("thread.native.fact.channel"), v: channel, once: true }] : under ? [{ k: say("thread.native.fact.under"), v: `#${under}` }] : []), ...labels],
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
  const where: Fact[] = box ? [{ k: say("thread.native.fact.sandbox"), v: size || say("thread.native.fact.new") }] : node ? [{ k: say("thread.native.fact.machine"), v: node }] : [];
  const folder = word(box?.folder) || word(call.args.folder);
  return {
    chip: /^[a-z]{1,16}$/.test(size) ? { target: say("thread.native.sandboxOf", { size }) } : isSayable(node) ? { target: node } : null,
    subject: null,
    facts: [...where, ...(folder ? [{ k: say("thread.native.fact.folder"), v: folder, mono: true }] : [])],
    // The job's own row says how it ends: NA-2 reads it live. Here, only what the call's answer said.
    status: state === "done" ? "started" : undefined,
    sections: [{ kind: "console", command, output: "" }],
  };
}
