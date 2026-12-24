// The way a pairing link goes, as picked on the devices step ("Other ways to connect"): kept while the guide is open,
// so the miniature and the step agree, and forgotten when it closes, so pill.link is the default again next time.

import { createSignal } from "solid-js";
import type { Via } from "../settings/Devices";

const [viaPick, setViaPick] = createSignal<Via | null>(null, { ownedWrite: true });
export { viaPick, setViaPick };
