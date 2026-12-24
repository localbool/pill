// The stand-in Assistant's clock: its rows say "this morning at 09:41", and the tests run at any hour. One day for
// every "today" time, chosen once, so the rows keep their order whatever the hour: today when the latest of them has
// passed, yesterday before it. Days are calendar days, so a clock change between them moves nothing.

export interface FixtureClock {
  /** `h:m` on the fixture's day, never later than now. */
  today(h: number, m: number): number;
  /** `h:m` the given number of days before the fixture's day. */
  ago(days: number, h: number, m: number): number;
}

/** `latest` is the latest `h:m` any `today` call uses; a later one throws, as it could land after now. */
export function fixtureClock(now: number, latest: readonly [number, number]): FixtureClock {
  const latestMin = latest[0] * 60 + latest[1];
  const day = new Date(now);
  day.setHours(latest[0], latest[1], 0, 0);
  const back = day.getTime() > now ? 1 : 0;
  const at = (days: number, h: number, m: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() - back - days);
    d.setHours(h, m, 0, 0);
    return d.getTime();
  };
  return {
    today(h, m) {
      if (h * 60 + m > latestMin) throw new Error(`fixture today(${h}, ${m}) is after its latest, ${latest[0]}:${latest[1]}`);
      return at(0, h, m);
    },
    ago: at,
  };
}
