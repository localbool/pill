// Where an opened link goes (a widget's tap, a notification's, another app's): pure rules for the shell's `openTarget`
// (`BridgeRuntime.tsx`). No link here ever starts the microphone: a widget's Dictate (Wave N7b) is a trusted native
// handoff (`share.intent`, `pill://intent/dictate`), opened as a Shortcut's request (`openIntent`), and only that, the
// App lock open, queues the composer's mic (`VoiceButton`).

import type { DeepLinkTarget } from "../platform/types";

/** What opening a link does: its own address, else (a task with no outcome named) its project's Inbox, else nothing. */
export type LinkRoute = { to: "hash"; hash: string } | { to: "needs"; project: string | null } | null;

/**
 * The route for a link whose address is `hash` (`inAppHashOf ?? hashFor`). Exactly one move, never two: a task with
 * an outcome opens the item, and only a task without one falls back to its project's Inbox.
 */
export function linkRoute(t: DeepLinkTarget, hash: string | null): LinkRoute {
  if (hash) return { to: "hash", hash };
  if (t.kind === "task") return { to: "needs", project: t.project ?? null };
  return null;
}
