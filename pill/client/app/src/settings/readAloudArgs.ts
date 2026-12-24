// Settings, Read aloud: the arguments `workspace.set_read_aloud` is sent. The record (and the device's copy, in
// `sync/src/predict.ts`) reads a `null` voice as "keep the one held" and a blank one as "let it go", so the voice is
// always sent as a string: the chosen name, or "" for "Device default".

import type { ReadAloud } from "../voice/PlayAloud";

export interface ReadAloudArgs {
  voice: string;
  rate: number;
  listen_after: boolean;
}

/** `now` with `patch` over it, as `workspace.set_read_aloud` takes it: a voice let go ("Device default") is "". */
export function readAloudArgs(now: ReadAloud, patch: Partial<ReadAloud>): ReadAloudArgs {
  const next = { ...now, ...patch };
  return { voice: next.voice || "", rate: next.rate, listen_after: next.listen_after };
}
