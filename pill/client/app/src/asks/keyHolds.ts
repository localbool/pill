/**
 * Keys held by any number of holders at once, each counted: a key is held while one holder still holds it. `claim`
 * gives the holder's release, which lets go once however often it is called. (A secret part's ask blocked for the
 * thread's composer: two places drawing the same ask, one let go, the other still holds it.)
 */
export interface KeyHolds {
  claim(key: string): () => void;
  has(key: string): boolean;
}

export function keyHolds(): KeyHolds {
  const counts = new Map<string, number>();
  return {
    claim(key) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        const n = (counts.get(key) ?? 1) - 1;
        if (n > 0) counts.set(key, n);
        else counts.delete(key);
      };
    },
    has: (key) => counts.has(key),
  };
}
