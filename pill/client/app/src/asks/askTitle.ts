// An ask's title as its page prints it. Pure.

import type { Row } from "@pill/sync";

/** The words alone, without the code ticks an agent or the hub put round a name (a heading draws no code). */
export const titleOf = (ask: Row): string => (typeof ask.title === "string" ? ask.title.trim() : "").replace(/`+([^`]*)`+/g, "$1");
