// How many sessions, in words: on a row, on Ready, and on the setup guide's capsule. On its own, for what draws the
// capsule reads nothing else of Memory's.

export const sessionsWord = (n: number, more = false): string => `${n.toLocaleString("en-GB")}${more ? " more" : ""} ${n === 1 ? "session" : "sessions"}`;
