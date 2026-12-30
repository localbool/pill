// Which asks this member has just let go of, by name: answered, dismissed, or gone with their thread (snoozed, settled).
// Read off each command as it is sent (`sync.ts` `send`), whichever screen, key or swipe sent it, so an ask that leaves
// a list says for itself whether it was the member's doing (`cleared.ts`). One its asker took back, or another device
// answered, is never here. A leaf: it knows no engine and needs no window.

/** How long after the hub took it an ask that leaves is still that command's doing. While the hub has not said, it is. */
export const HAND_MS = 4000;

const str = (v: unknown): string => (typeof v === "string" ? v : "");
type Args = Readonly<Record<string, unknown>>;

/** The asks, threads and requests a command lets go of; none for any other command. */
export function letGoBy(name: string, a: Args): string[] {
  switch (name) {
    case "ask.answer":
    case "ask.withdraw":
    case "vault.unlock_for_ask":
    case "vault.replace_secret_for_ask":
      return [str(a.ask)].filter(Boolean);
    case "ask.answer_many":
      return [...new Set((Array.isArray(a.answers) ? a.answers : []).map((x) => str((x as Args | null)?.ask)).filter(Boolean))];
    case "thread.snooze":
      return a.until === null || a.until === undefined ? [] : [str(a.thread)].filter(Boolean);
    case "thread.archive":
      return [str(a.thread)].filter(Boolean);
    case "integration.resolve_access_request":
      return [str(a.request)].filter(Boolean);
    default:
      return [];
  }
}

/** `going`: how many commands about it the hub has not answered yet; `at`: when it last took one. */
const gone = new Map<string, { going: number; at: number }>();
const clock = (): number => performance.now();

/** A command sent: `answer` says whether the hub took it. */
export function sentByHand(name: string, args: Args, answer: unknown, now: () => number = clock): void {
  // Taken back, it waits again: should it leave once more, that is another's doing until the member acts on it.
  if (name === "ask.take_back") return void gone.delete(str(args.ask));
  const ids = letGoBy(name, args);
  if (!ids.length) return;
  for (const [id, n] of gone) if (!n.going && now() - n.at > HAND_MS) gone.delete(id);
  for (const id of ids) {
    const n = gone.get(id) ?? { going: 0, at: -Infinity };
    n.going++;
    gone.set(id, n);
    const end = (ok: boolean) => {
      n.going--;
      if (ok) n.at = now();
      else if (!n.going && now() - n.at > HAND_MS && gone.get(id) === n) gone.delete(id);
    };
    Promise.resolve(answer).then((r) => end((r as { ok?: unknown } | null | undefined)?.ok === true), () => end(false));
  }
}

/** Whether one of `ids` (an ask's own, its thread's) was let go of by this member's hand just now. */
export function byHand(ids: ReadonlyArray<string | null | undefined>, at: number = clock()): boolean {
  return ids.some((id) => {
    const n = id ? gone.get(id) : undefined;
    return !!n && (n.going > 0 || at - n.at <= HAND_MS);
  });
}
