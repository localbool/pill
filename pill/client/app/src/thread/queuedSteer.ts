// A queued message sent into the running turn ("Send now"): its words as they are, its tags, and the files it came
// with, so nothing it carries is lost on the way. A steer from the app is the member's own, so a message that came in
// on a channel (a contact's text or photo) never goes so: it waits for its turn, told as the contact's. Nor does one
// whose words already hold the block of what it carries (comments, references, and with them its files): its files
// could not be given again without saying them twice. Nor does one queued for another target than the running turn's
// (`execution_target`, the hub's `ExecutionTarget::met_by`): its harness, model or effort, each it names, must already be
// the turn's; else it waits for its own turn there, which a steer would never give it.

import type { Json, Row } from "@pill/sync";
import { mayCarryAttached, readAttached } from "../attach/format";
import { harnessId } from "../settings/harnessAuth";

export interface QueuedSteer {
  name: "thread.steer" | "thread.send_attached";
  args: Record<string, Json>;
}

/** Where a turn runs: its harness, model and effort, each possibly unknown. */
export interface RunningTarget {
  harness: string | null;
  model: string | null;
  effort: string | null;
}

const said = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/**
 * Whether `m`'s target is met by the turn running on `running` (`ExecutionTarget::met_by`): one naming nothing is; else
 * each half it names must be the turn's: its harness by id, its model, its effort in any case (an empty effort, none).
 * A turn known only by its harness (a string) meets a target naming its harness alone.
 */
export function metBy(m: Row, running: RunningTarget | string | null | undefined): boolean {
  const t = m.execution_target as Row | null | undefined;
  if (!t || typeof t !== "object") return true;
  const at: RunningTarget = typeof running === "string" ? { harness: running, model: null, effort: null } : (running ?? { harness: null, model: null, effort: null });
  const harness = said(t.harness);
  if (harness && !(said(at.harness) && harnessId(harness) === harnessId(said(at.harness)))) return false;
  const model = said(t.model);
  if (model && model !== said(at.model)) return false;
  if (typeof t.effort === "string" && t.effort.trim().toLowerCase() !== said(at.effort).toLowerCase()) return false;
  return true;
}

/**
 * A queued message the member wrote in the app: never a channel's (`via`), nor one the hub, a routine or a thread
 * queued. (Not `blocks.ts`'s `ownMessage(from, me)`, which asks whether a sent message is the signed-in member's.)
 */
export function memberQueued(m: Row): boolean {
  if (typeof m.via === "string" && m.via) return false;
  const by = m.by as Row | null | undefined;
  return !(by && typeof by === "object" && by.kind !== "member");
}

/**
 * Whether the queue's switch chip may retarget `m`: the member's own, kept by the hub (an id it names, never a local
 * row not yet confirmed, as `queuedOrder`'s `movable`), and with no block of what it carries already in its words. A
 * block in one that may carry none (`mayCarryAttached`: a plain `thread.send`, #44299 N6) is its words, never one.
 */
export function canRetarget(m: Row): boolean {
  return m.local !== true && typeof m.id === "string" && m.id !== "" && memberQueued(m) && !(mayCarryAttached(m) && readAttached(typeof m.text === "string" ? m.text : ""));
}

/**
 * How `m` goes into `thread`'s running turn now; `null` when it cannot go without losing something, or when it is
 * queued for another target than the one the turn runs on (`running`).
 */
export function steerOf(thread: string, m: Row, running?: RunningTarget | string | null): QueuedSteer | null {
  if (!metBy(m, running)) return null;
  // A channel's message (`via`), or one the hub, a routine or a thread queued: sent now it would be the member's own
  // words and files, not its sender's.
  if (!memberQueued(m)) return null;
  // The device's own copy of one sent with what it carries (`predict.ts`), on its way to the hub: in the composer's
  // words, its chips as tokens the hub has not taken yet. It goes as it was sent, once the hub's row holds it.
  if (m.carries === true) return null;
  const text = typeof m.text === "string" ? m.text : "";
  const args: Record<string, Json> = { thread, text };
  const tags = (m.mentions as Row[] | undefined) ?? [];
  if (tags.length) args.mentions = tags as unknown as Json;
  // A block `thread.send_attached` wrote (comments, references, view choices, files): steered as words it would be a
  // plain steer (`attached: false`) and all it carries lost. It goes whole, in its turn.
  if (mayCarryAttached(m) && readAttached(text)) return null;
  const files = (m.attachments as Row[] | undefined) ?? [];
  if (!files.length) return text.trim() ? { name: "thread.steer", args } : null;
  const ids = files.map((f) => (f && typeof f.id === "string" ? f.id : ""));
  // One it cannot name: it goes whole, in its turn.
  if (ids.some((id) => !id)) return null;
  // The hub carries each file it keeps into the turn, as a steer from the app with files does.
  return { name: "thread.send_attached", args: { ...args, steer: true, attachments: ids } };
}
