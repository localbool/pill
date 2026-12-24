// A command whose row is drawn ahead of the hub's answer (`@pill/sync`'s `PREDICT`): sent at once, with nothing said
// while it holds (the row moved is the screen's yes). If the hub refuses it, the row goes back as it was and a fault
// toast says why in plain words, so nothing snaps back unexplained. A sign-out's refusal of every command still
// waiting is said by the sign-out screen, never once per command.

import { toast } from "../kit/Toast";
import { send } from "../sync";
import { plainWords } from "./refusals";

/** Why a command's refusal stays unsaid here: the device was signed out, which its own screen says. */
const UNSAID = new Set(["signed_out"]);

/**
 * `send(name, args)` now, and a fault toast (`fallback`, or the hub's reason when plain) if the hub refuses it: in place
 * of the toast `id` when one said the change at once, so the screen never says both.
 */
export function sendSaid(name: string, args: Record<string, unknown>, fallback: string, id?: string): ReturnType<typeof send> {
  const c = send(name, args);
  const fault = (reason: unknown) => void toast({ ...(id ? { id, actions: [] } : {}), text: plainWords(reason, fallback), tone: "fault" });
  c.answer.then(
    (a) => {
      if (!a.ok && !UNSAID.has(String(a.rejected?.why ?? ""))) fault(a.reason);
    },
    fault,
  );
  return c;
}
