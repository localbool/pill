// Keeps the native share sheets' places in step (`syncShareTargets`), the projects' pictures with them. The places go as
// soon as they change; a picture follows once it is read here (`pictures.ts`), as a small PNG, with those read about the
// same time, so a phone with many projects writes its Keychain or vault once or twice, not once a picture.
//
// The app keeps a picture's bytes only while a project it was last told of names it, and forgets the rest. So a picture
// counts as sent only once the app said it kept them, and only until the places stop naming it: a project given its
// earlier picture back has it sent again. One call at a time, so "sent" is always said of the places the app has.
//
// A sign-out here deletes the device's token first, and the app then forgets all of this by itself, while the page stays a
// few seconds more, its member still known: stopped before that (`stopShareTargetSyncs`), it writes nothing back.
//
// A leaf: what it reads and calls is handed to it (`shell/BridgeRuntime.tsx`), so `test/share-target-sync.test.mjs` runs it
// with no page.

import type { ShareTargets } from "./types";

/** A picture's side as the sheets are sent it: their icon is 20 points, on screens of up to four pixels a point. */
export const SHARE_PICTURE_EDGE = 80;
/** The most bytes of one picture the apps keep. */
export const SHARE_PICTURE_MOST = 64 * 1024;
/** The most pictures in one call: a phone with hundreds of projects sends them in turns. */
export const SHARE_PICTURES_A_CALL = 24;
/** Pictures read this close together go in one call, */
const BATCH_AFTER = 150;
/** but none waits longer than this for the ones after it. */
const BATCH_WITHIN = 1000;
/** A call the app refused is made once more, this long after. */
const RETRY_AFTER = 2000;

export interface ShareTargetSyncDeps {
  /** Tells the app (null: forget everything); whether it kept what it was told. */
  sync(targets: ShareTargets | null): Promise<boolean>;
  /** A picture by its hash, when it is in memory; else have it read, and be given it when it is. */
  inMemory(at: string): string | null;
  warm(at: string): void;
  whenRead(at: string, give: (src: string) => void): () => void;
  /** A picture as the sheets are sent it, base64; null when it cannot be made one. */
  thumbnail(src: string): Promise<string | null>;
}

export interface ShareTargetSync {
  /** The places now: sent at once, with the pictures ready; the rest follow. */
  set(targets: ShareTargets): void;
  /** Signed out: the app forgets its places and pictures, and nothing begun before is counted. */
  clear(): void;
  /** For good: the app is told nothing more, whatever comes after. */
  stop(): void;
}

/** Those that have not stopped: one, in the app. */
const live = new Set<ShareTargetSync>();

/** This page is signing out and loads again after: nothing of it reaches the native sheets any more. */
export function stopShareTargetSyncs(): void {
  for (const s of [...live]) s.stop();
}

export function createShareTargetSync(deps: ShareTargetSyncDeps): ShareTargetSync {
  let targets: ShareTargets | null = null;
  /** The pictures the places name. */
  let named = new Set<string>();
  /** Pictures the app has, of those it was last told of. */
  const sentPictures = new Set<string>();
  /** Made small, and not yet known to be kept. */
  const ready = new Map<string, string>();
  /** Being read or made small, each with what stops its wait. */
  const coming = new Map<string, () => void>();
  /** Could not be made small: not tried again until the places name it anew. */
  const unusable = new Set<string>();
  /** One more each sign-out: what was begun before it counts for nothing after. */
  let epoch = 0;
  let due = false;
  let running = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let waitingSince = 0;
  let retry: ReturnType<typeof setTimeout> | null = null;
  /** The next call is the second try: refused too, it is not made a third time. */
  let again = false;
  let stopped = false;
  /** Pictures are made small one at a time: each may be 1 MiB, and a phone opens with all its projects' at once. */
  let making: Promise<unknown> = Promise.resolve();

  const unschedule = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    waitingSince = 0;
  };

  /** A picture came: sent with the others coming about now. */
  const schedule = () => {
    const now = Date.now();
    if (timer !== null) clearTimeout(timer);
    waitingSince ||= now;
    timer = setTimeout(send, Math.max(0, Math.min(BATCH_AFTER, waitingSince + BATCH_WITHIN - now)));
  };

  const send = () => {
    unschedule();
    if (retry !== null) clearTimeout(retry);
    retry = null;
    due = true;
    if (!running) void run();
  };

  const run = async () => {
    running = true;
    while (due && targets) {
      due = false;
      const from = epoch;
      const told = named;
      const second = again;
      again = false;
      const batch = [...ready].slice(0, SHARE_PICTURES_A_CALL);
      // All that came go now: the timer set for them has nothing left to send.
      if (batch.length === ready.size) unschedule();
      const kept = await deps.sync(batch.length ? { ...targets, pictures: Object.fromEntries(batch) } : targets).catch(() => false);
      if (from !== epoch) continue;
      // The app let go of every picture these places do not name.
      for (const at of sentPictures) if (!told.has(at)) sentPictures.delete(at);
      if (kept) {
        for (const [at] of batch) {
          sentPictures.add(at);
          ready.delete(at);
        }
        // More than one call takes, or come meanwhile: those still coming about now have their own timer.
        if (ready.size && timer === null) due = true;
      } else if (!second && !due) {
        retry = setTimeout(() => {
          again = true;
          send();
        }, RETRY_AFTER);
      }
      // One named again while the call that left it out was under way was let go of all the same: it goes again.
      for (const at of named) want(at);
    }
    running = false;
  };

  const got = (at: string, src: string) => {
    const from = epoch;
    const mine = () => {};
    coming.get(at)?.();
    coming.set(at, mine);
    const wanted = () => from === epoch && coming.get(at) === mine;
    making = making.then(async () => {
      if (!wanted()) return;
      const small = await deps.thumbnail(src).catch(() => null);
      if (!wanted()) return;
      coming.delete(at);
      if (!small) return void unusable.add(at);
      ready.set(at, small);
      schedule();
    });
  };

  const want = (at: string) => {
    if (sentPictures.has(at) || ready.has(at) || coming.has(at) || unusable.has(at)) return;
    const src = deps.inMemory(at);
    if (src) return got(at, src);
    coming.set(at, () => {});
    let once = false;
    const stop = deps.whenRead(at, (read) => {
      if (once) return;
      once = true;
      got(at, read);
    });
    if (!once) coming.set(at, stop);
    deps.warm(at);
  };

  /** What was begun counts for nothing, and nothing is kept of it. */
  const forget = () => {
    epoch += 1;
    unschedule();
    if (retry !== null) clearTimeout(retry);
    retry = null;
    again = false;
    due = false;
    targets = null;
    named = new Set();
    sentPictures.clear();
    ready.clear();
    unusable.clear();
    for (const stop of coming.values()) stop();
    coming.clear();
  };

  const self: ShareTargetSync = {
    set(next) {
      if (stopped) return;
      again = false;
      targets = next;
      named = new Set(next.projects.flatMap((p) => (p.picture ? [p.picture] : [])));
      for (const [at, stop] of coming) {
        if (named.has(at)) continue;
        stop();
        coming.delete(at);
      }
      for (const at of ready.keys()) if (!named.has(at)) ready.delete(at);
      for (const at of unusable) if (!named.has(at)) unusable.delete(at);
      send();
      for (const at of named) want(at);
    },
    clear() {
      if (stopped) return;
      forget();
      void deps.sync(null).catch(() => {});
    },
    stop() {
      stopped = true;
      live.delete(self);
      forget();
    },
  };
  live.add(self);
  return self;
}

/** A data address' bytes as base64, when there are few enough to send as they are. */
function asIs(src: string): string | null {
  const data = src.slice(src.indexOf(",") + 1);
  const bytes = (data.length / 4) * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
  return data && bytes <= SHARE_PICTURE_MOST ? data : null;
}

/**
 * A picture (a data address) as the native sheets are sent it: its middle square drawn to 80 x 80, as `object-fit: cover`
 * draws it in the app, a PNG with its transparency kept, base64 with nothing before it. Where nothing can be drawn (no
 * canvas), the picture itself if it is small enough. Null when it cannot be read or is too large.
 */
export async function shareThumbnail(src: string): Promise<string | null> {
  if (typeof document === "undefined") return asIs(src);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SHARE_PICTURE_EDGE;
  const ctx = canvas.getContext("2d");
  if (!ctx) return asIs(src);
  const img = new Image();
  const read = await new Promise<boolean>((done) => {
    img.onload = () => done(true);
    img.onerror = () => done(false);
    img.src = src;
  });
  const { naturalWidth: w, naturalHeight: h } = img;
  if (!read || !w || !h) return null;
  const side = Math.min(w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, (w - side) / 2, (h - side) / 2, side, side, 0, 0, SHARE_PICTURE_EDGE, SHARE_PICTURE_EDGE);
  const png = canvas.toDataURL("image/png");
  return png.startsWith("data:image/png;base64,") ? asIs(png) : null;
}
