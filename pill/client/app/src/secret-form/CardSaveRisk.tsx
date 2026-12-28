// What saying yes to a vault card saved on file risks, on the ask in the app and on the `secrets.pill.link` form alike:
// one fixed sentence, right above the answers. It takes no word of the asker's, is never cut, folded or dismissed, and
// is drawn from `cardSaveRisk` alone, so no name an agent writes changes what it says.

import type { JSX } from "@solidjs/web";
import { Ic } from "./bits";
import { cardSaveRisk } from "./vaultWords";

export function CardSaveRisk(): JSX.Element {
  return (
    <p class="vt-risk">
      <Ic i="i-warn" class="u-ic" />
      <span>{cardSaveRisk()}</span>
    </p>
  );
}
