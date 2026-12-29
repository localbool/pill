// The licence texts this app carries beside the web client's own: the Android app's from Google Play has some. The app
// reads them out of its own files, asked once, as these pages may be an update's, which brings none of them.

import { createSignal } from "solid-js";
import { getPlatform } from "../../platform";
import { ownTexts } from "./catalog";
import type { LicenseText } from "./catalog";

const NONE: readonly LicenseText[] = [];
const [own, setOwn] = createSignal<readonly LicenseText[] | null>(null, { ownedWrite: true });
let asked = false;

/** Asks the app for its own texts, as General opens (so the list has them when it is drawn) and as the licences do. Once:
 *  again only when it could not read them. */
export function askNotices(): void {
  const ask = getPlatform().notices;
  if (!ask || asked) return;
  asked = true;
  void ask().then(
    (notices) => setOwn(ownTexts(notices)),
    () => {
      asked = false;
      setOwn(NONE);
    },
  );
}

/** This app's own texts; null until it has answered (`askNotices`). None in a browser. */
export const appNotices = (): readonly LicenseText[] | null => (getPlatform().notices ? own() : NONE);
