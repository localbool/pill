// Saving a file the hub keeps or a machine has, by its address on the hub: a ticket that says `attachment` (`stream.ts`),
// saved the one way every screen saves (`download.ts`). Apart from both: `download.ts` never imports the line (a screen
// drawn on the server saves through it), and `stream.ts` never imports the toasts (its readers run without a page).

import { answers, mintStreamUrl } from "./stream";
import type { StreamTarget } from "./stream";
import { saveClock, saveDirectUrl, saveUrlNatively, savesNatively } from "./download";

/**
 * Saves a file straight from the hub when the screen reaches it directly: the app's own fetch on iOS and Android, the
 * share sheet or Safari's download on an iPhone or iPad, a link elsewhere. True once it is handled (saved, shared, put
 * away, waiting on a tap, or refused by the app for a sheet of its own already up, which is said); false when it
 * cannot be (no direct address, no ticket, the address does not answer, or the app could not fetch it), and the caller
 * reads it over the line instead.
 */
export async function saveStreamTarget(target: StreamTarget, name: string, opts: { mime?: string } = {}): Promise<boolean> {
  const started = saveClock();
  const got = await mintStreamUrl(target, "attachment");
  if (!got) return false;
  const file = name || got.name;
  const mime = opts.mime ?? got.media_type;
  // The app fetches it itself, and checks the answer is the file; failing, the line's bytes go over in pieces. Never
  // when it refused for a sheet already up: those bytes would only meet the same refusal.
  if (savesNatively()) {
    const r = await saveUrlNatively(got.url, file, mime);
    return r.outcome !== "failed" || r.busy;
  }
  if (!(await answers(got.url))) return false;
  await saveDirectUrl(got.url, file, {
    mime,
    size: got.size,
    attachment: true,
    started,
    remint: async () => (await mintStreamUrl(target, "attachment"))?.url ?? null,
  });
  return true;
}

/** `saveStreamTarget`, by the name the screens knew it by. */
export const streamDownload = (target: StreamTarget, name: string): Promise<boolean> => saveStreamTarget(target, name);
