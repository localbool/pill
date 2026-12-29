// How many sessions, in words: on a row, on Ready, and on the setup guide's capsule. On its own, for what draws the
// capsule reads nothing else of Memory's.

import "../i18n/catalogs/en/memory";
import { t } from "../i18n/t";

export const sessionsWord = (n: number, more = false): string => t(more ? (n === 1 ? "memory.count.moreSessions.yesOne" : "memory.count.moreSessions.yesMany") : (n === 1 ? "memory.count.moreSessions.noOne" : "memory.count.moreSessions.noMany"), { n: n.toLocaleString("en-GB") });
