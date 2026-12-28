// The licence texts this app carries beside the web client's own: the Android app's from Google Play has some. The app
// reads them out of its own files, asked once, as these pages may be an update's, which brings none of them.

import { createSignal } from "solid-js";
import { getPlatform } from "../../platform";
import { ownTexts } from "./catalog";
import type { LicenseText } from "./catalog";

const NONE: readonly LicenseText[] = [];
const [own, setOwn] = createSignal<readonly LicenseText[] | null>(null, { ownedWrite: true });
let asked = false;

/** This app's own texts, asked for the first time they are read; null until it has answered. None in a browser. */
export function appNotices(): readonly LicenseText[] | null {
  const ask = getPlatform().notices;
  if (!ask) return NONE;
  if (!asked) {
    asked = true;
    void ask().then((notices) => setOwn(ownTexts(notices)), () => setOwn(NONE));
  }
  return own();
}
