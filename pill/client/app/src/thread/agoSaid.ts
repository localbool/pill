// How long ago, in the thread's own tight places (a turn's header, a card's corner): English in the boards' short form
// (`now`, `9 min`), Chinese as every other time there says it (`刚刚`, `9分钟前`), which has no shorter one.

import { localeNow } from "../i18n/current";
import { ago as longAgo } from "../kit/say";
import { ago as shortAgo } from "../ui";

export const agoSaid = (at: number | null | undefined, now = Date.now()): string => (localeNow() === "en" ? shortAgo(at, now) : longAgo(at, now));
