/**
 * How long ago, to the second while it is recent: `2 s ago`, `4 min ago`, `3 h ago`, `2 d ago`. Rounded to the nearest
 * of a unit, and said in the next one up once that makes a whole one of it: never `60 min ago` or `24 h ago`.
 */
export function since(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return `${s} s ago`;
  const min = Math.round(s / 60);
  if (min < 60) return `${min} min ago`;
  const h = Math.round(s / 3600);
  if (h < 24) return `${h} h ago`;
  return `${Math.round(s / 86_400)} d ago`;
}
