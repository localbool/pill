// The files an ask or a notice pins, read from the hub: alone here because a lock-screen answer asks it from the first
// screen (`shell/BridgeRuntime.tsx`), where nothing else of the deliverables' bridge is wanted.

import { read } from "../sync";
import type { PinsRead } from "./hubBridge";

export function readPins(subject: { notice: string } | { ask: string }): Promise<PinsRead> {
  return read<PinsRead>("deliverables.pins", subject);
}
