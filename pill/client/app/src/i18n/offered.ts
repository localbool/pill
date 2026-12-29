// Whether the hub this screen is on offers the app's languages (`feat:i18n_chinese`), for what is drawn otherwise beside
// the words themselves: the type a Chinese text is set in, the space it is given, what a menu takes as a letter. Where it
// is not offered an English app is as it always was. A leaf that knows no engine: `features.ts` says it here.

import { localeNow } from "./current";

let said: () => boolean | null = () => null;
export const chineseOfferedBy = (from: () => boolean | null): void => void (said = from);

/** Read as it draws, so it follows the hub's next welcome. Before one, an app that already speaks Chinese was offered it. */
export const chineseOffered = (): boolean => said() ?? localeNow() !== "en";
