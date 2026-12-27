import { ago } from "../kit/say";

/**
 * How long ago, to the second within the first minute (`0 s ago` to `59 s ago`, for lines that tick), then as every
 * other screen says it (`ago`): `4 min ago`, `3 h ago`, `2 d ago`, and the date from a week on. "" when it is not known.
 */
export function since(at: number, now: number): string {
  if (typeof at !== "number" || !Number.isFinite(at) || at <= 0) return "";
  const s = Math.max(0, Math.floor((now - at) / 1000));
  return s < 60 ? `${s} s ago` : ago(at, now);
}
