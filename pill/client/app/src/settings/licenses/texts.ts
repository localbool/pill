// The app's own licence files, read from its root (`/licenses/`, in the web app, the desktop app and the iOS and Android
// apps alike, whatever path its page is at: a pairing link's is `/pair/<hub>`) and from nowhere else. What the app itself
// carries beside them comes with its name (`notices.ts`).

const kept = new Map<string, Promise<string>>();

/** Whether what came is the app's page, not the file: Capacitor and a hub answer an address they lack with index.html, as a 200. */
export const isPage = (body: string): boolean => /^\s*<!doctype html/i.test(body);

/** One file of `licenses/`, asked for once; one that failed is asked for again the next time. */
export function readLicense(file: string): Promise<string> {
  const had = kept.get(file);
  if (had) return had;
  const asked = (async () => {
    const res = await fetch(`/licenses/${file}`);
    if (!res.ok) throw new Error(`${file}: ${res.status}`);
    const body = await res.text();
    if (!body.trim() || isPage(body)) throw new Error(`${file} is not in this build`);
    return body;
  })();
  kept.set(file, asked);
  asked.catch(() => kept.delete(file));
  return asked;
}
