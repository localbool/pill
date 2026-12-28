// The fixed words Wave 1 (`pill_proto::terminal`) refuses with, and which of them mean a terminal can't be watched here
// again. Pure, but for the words it draws them in.

import { t } from "../i18n/t";
import "../i18n/catalogs/en/terminal";
import type { Key } from "../i18n/types";

export const REMOTE_OFF = "Remote commands are off on this machine";
export const NODE_TOO_OLD = "Update this machine's Pill Node";
export const NOT_FOUND = "Terminal not found";
export const OWNER_ONLY = "Only the workspace's owner";
const NO_ANSWER = "did not answer";
/** Why a machine's clipboard was not read (`TERMINAL_CLIPBOARD_*`): nothing on it, none there to read, more than 1 MiB. */
export const CLIPBOARD_EMPTY = "clipboard is empty";
export const CLIPBOARD_UNAVAILABLE = "clipboard is unavailable";
export const CLIPBOARD_TOO_LARGE = "clipboard holds more than 1 MB";

/** `TERMINAL_GONE` of `@pill/sync` (`client.ts`): what it lets a terminal go for. Any other refusal it asks again after. */
export const GONE: readonly string[] = [NOT_FOUND, OWNER_ONLY, NODE_TOO_OLD];

/** Whether a refused subscribe is the end of it here; if not (the line dropped, no answer in time, offline) it passes. */
export const isGone = (reason: string): boolean => GONE.some((g) => reason.includes(g));

/** What an ask of a machine that is away for now fails with: it, or this device's own line, is down, or it never answered. */
const AWAY: readonly string[] = ["offline", "the line dropped", "went away", "did not answer"];

/** Whether an ask failed because its machine could not be asked, not because it said no. */
export const isAway = (reason: string): boolean => AWAY.some((a) => reason.includes(a));

export const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Each of them as it is drawn: a token, never the sentence it is refused with. */
const WORDS = [
  [NODE_TOO_OLD, "terminal.reason.updateNeeded"],
  [REMOTE_OFF, "terminal.reason.remoteOff"],
  [NOT_FOUND, "terminal.reason.closed"],
  [OWNER_ONLY, "terminal.reason.ownerOnly"],
  // The hub's words and this device's own line's (`AWAY`): "This machine is offline", "the machine went away".
  ["offline", "terminal.reason.offline"],
  ["went away", "terminal.reason.offline"],
  ["the line dropped", "terminal.reason.offline"],
  [NO_ANSWER, "terminal.reason.noAnswer"],
  [CLIPBOARD_EMPTY, "terminal.reason.clipboardEmpty"],
  [CLIPBOARD_UNAVAILABLE, "terminal.reason.clipboardUnavailable"],
  [CLIPBOARD_TOO_LARGE, "terminal.reason.clipboardTooLarge"],
] as const satisfies readonly (readonly [string, Key])[];

/** The token for a reason; `other` for one with none of its own (a folder that is not there says so itself). */
export const wordOf = (reason: string, other: string): string => {
  const said = WORDS.find(([r]) => reason.includes(r));
  return said ? t(said[1]) : other;
};

/**
 * What a sandbox with no name of its own is kept as; `sandboxNamed` is how it is drawn. Here and not in `sandboxes.ts`,
 * which reads Settings' words: the first screen's sidebar names a terminal's sandbox (`sessions.ts`).
 */
export const UNNAMED = "Cloud sandbox";
export const sandboxNamed = (name: string): string => (name === UNNAMED ? t("terminal.screen.cloudSandbox") : name);

/** Two tokens in one spoken line. */
export const both = (a: string, b: string): string => t("terminal.reason.both", { a, b });
