// The setup the guide reads, shared by its screens: made once by the guide's frame (`useSetup`) and read by any part
// of it, so every screen sees the same live rows.

import { createContext, useContext } from "solid-js";
import type { Accessor } from "solid-js";
import type { Setup } from "./live";
import type { Done } from "./state";

export const SetupContext = createContext<Setup>();

/** Which steps are done, as the guide's frame reads them; none before it has. */
export function useSetupDone(): Accessor<Done> {
  const s = useContext(SetupContext);
  return () => s?.done() ?? { how: false, assistant: false, harnesses: false, devices: false, ready: false };
}
