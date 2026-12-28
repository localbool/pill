import { ago } from "../kit/say";

/**
 * How long ago, for a line that ticks: to the second within the first minute (`0 s ago` to `59 s ago`), where the
 * kit's `ago` says `Just now`; from a minute on it is the kit's own word: `4 min ago`, `3 h ago`, `2 d ago`, and the
 * date from a week on. "" when it is not known.
 */
export function since(at: number, now: number): string {
  if (typeof at !== "number" || !Number.isFinite(at) || at <= 0) return "";
  const s = Math.max(0, Math.floor((now - at) / 1000));
  return s < 60 ? `${s} s ago` : ago(at, now);
}

/** Whether a time as `ago` or `since` said it is a date by now (`13 Dec`, `13 Dec 2025`), no longer how long ago. */
export const saysDate = (said: string): boolean => said !== "" && said.toLowerCase() !== "just now" && !said.endsWith(" ago");
