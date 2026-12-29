// Why a picture chosen here was not taken (`pictures.ts` `prepareIconUpload`, `prepareAvatarUpload`), as it is drawn: those
// fail with an English sentence of their own, which tells one from another.

import { AVATAR_TOO_LARGE, AVATAR_UNREADABLE, ICON_TOO_LARGE } from "../pictures";
import { wordsBy } from "./wordsBy";

const WHY: Readonly<Record<string, string>> = wordsBy({ [ICON_TOO_LARGE]: "common.kit.picture.iconLarge", [AVATAR_UNREADABLE]: "common.kit.picture.unreadable", [AVATAR_TOO_LARGE]: "common.kit.picture.large" });
/** One of those in the app's language; any other (the browser's own) as it is. */
export const pictureWhy = (words: string): string => (Object.hasOwn(WHY, words) ? WHY[words]! : words);
