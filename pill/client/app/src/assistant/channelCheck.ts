// What `channel.check` last said of the channel on an open page, kept in step with the hub. Its Health row says that a
// channel is at fault and why, never which field: the check names that. So the check is asked for each fault the hub
// reports, one it knew of as the page opened and one that arrives while the page is open alike.

import { createEffect, createSignal } from "solid-js";
import type { Accessor } from "solid-js";

export interface LiveCheck<T> {
  /** The last answer the hub's word since has not overtaken. */
  checked: Accessor<T | null>;
  checking: Accessor<boolean>;
  /** Asks again, unless one is out. `quiet`: a failure is not told. */
  check: (quiet: boolean) => Promise<void>;
}

/**
 * `fault` names the fault the hub reports now ("" for none, `faultOf`). `ask` sends the check: null when it could not be
 * made. `failed` tells of a check the member asked for that failed.
 */
export function liveCheck<T extends { ok: boolean }>(p: { fault: Accessor<string>; can: () => boolean; ask: () => Promise<T | null>; failed: () => void }): LiveCheck<T> {
  const [checked, setChecked] = createSignal<T | null>(null, { ownedWrite: true });
  const [checking, setChecking] = createSignal(false, { ownedWrite: true });
  // Beside the signal, which reads as it was until the next flush.
  let out = false;
  const check = async (quiet: boolean) => {
    if (out || !p.can()) return;
    out = true;
    setChecking(true);
    let of: string;
    let got: T | null;
    // A fault that arrived while a check was out may not be the one it looked at: asked once more.
    do {
      of = p.fault();
      got = await p.ask();
    } while (p.fault() && p.fault() !== of && p.can());
    out = false;
    setChecking(false);
    if (got && !got.ok && of && !p.fault()) return; // The hub has said since that it is well.
    if (got) setChecked(() => got);
    if (!got?.ok && !quiet) p.failed();
  };
  createEffect(p.fault, (now) => {
    // A new fault overtakes any answer, a passed one too; a recovery only one that failed.
    setChecked((was) => (now || !was?.ok ? null : was));
    if (now) void check(true);
  });
  return { checked, checking, check };
}
