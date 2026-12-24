// The setup sheet's creates on their way (a connection, a profile), counted, so a take-back can wait for every one of
// them to land before it takes back what they made (SetupSheet.tsx `takeBack`). Without the wait a row that lands after
// "Stop waiting" stays behind the idle sheet reading as Connected, and a quick "Continue" builds on a connection that
// is about to go.

export interface InFlight {
  /** How many creates are on their way. */
  count: () => number;
  /** Counts `call` while it is on its way; what it answers is passed through. */
  track: <T>(call: Promise<T>) => Promise<T>;
  /** Ends once no create is on its way, those started while it waits included. Never rejects. */
  landed: () => Promise<void>;
}

export function inFlight(): InFlight {
  const on = new Set<Promise<unknown>>();
  return {
    count: () => on.size,
    track: <T>(call: Promise<T>): Promise<T> => {
      const counted: Promise<T> = call.finally(() => on.delete(counted));
      on.add(counted);
      return counted;
    },
    landed: async () => {
      while (on.size) await Promise.allSettled([...on]);
    },
  };
}
