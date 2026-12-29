// A picture put on a wiki page from the editor (dropped, pasted or picked): checked here first (`imageProblem`), then
// sent up as the composer sends a file (`attach/transfer`'s `uploadFile`: whole when small, else a piece at a time,
// in relay-sized pieces when the line may cross a pill.link relay, paced there by the engine beside everything else
// on the line (`@pill/sync`, `pace.ts`), at most a few uploads at once through `inTurn`), and only then made the
// wiki's own (`wiki.asset_upload` with the kept `attachment`), which answers its `pill-wiki-asset://was_…`. No message
// ever holds the whole picture, so a large one never fills the relay's stream (which closes the line past 1 MiB).
// `stopped`: the editor gone, nothing more is sent.

import { UploadStopped, inTurn, uploadFile } from "../attach/transfer";
import type { Answer, DirectUpload, Send } from "../attach/transfer";
import { isSlowRelay, lineTakesBytes, mayCrossRelay, send } from "../sync";
import { directUpload, hubPipelinesUploads, relayFragment } from "../files/stream";
import { altFrom, cleanFilename, imageProblem, uploadRefusal, uploadedAsset } from "./editing";
import { wikiOfKey } from "../md/imageRef";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/wiki";

/** A picture the wiki keeps now: its asset and the words it was given. */
export interface Uploaded {
  asset: string;
  alt: string;
}

/** An upload that didn't go: why, in everyday words. */
export class UploadError extends Error {}

export { UploadStopped };

const LOST = (): string => t("wiki.pic.connection");
const FAILED = (): string => t("wiki.pic.notUploaded");

/**
 * How a picture goes up: the line's `send`, whether it may cross a relay now, whether the line carries a file's bytes
 * as they are and the hub takes pieces pipelined (each asked again before each piece), plain HTTP straight to the hub
 * when there is a way, and the queue it waits its turn in; the app's own unless given (a test gives a line of its own).
 */
export interface Via {
  send: Send;
  relay: () => boolean;
  binary: () => boolean;
  pipelined: () => boolean;
  /** The fragment the line's relay agreed (0: not known), so a 512 KiB pill.link keeps more pieces on their way. */
  fragment: () => number;
  /** Whether it is a slow line through a relay: small pieces, two at a time. */
  slow: () => boolean;
  direct: () => DirectUpload | undefined;
  run: <T>(task: () => Promise<T>) => Promise<T>;
}

const live: Via = {
  send: (name, args) => send(name, args).answer as Promise<Answer>,
  relay: mayCrossRelay,
  binary: lineTakesBytes,
  pipelined: hubPipelinesUploads,
  fragment: relayFragment,
  slow: isSlowRelay,
  direct: directUpload,
  run: inTurn,
};

/**
 * Sends a picture to a wiki (`wiki`: a project's id, or `contact:` and a contact's, as `scopeKey` writes it); throws `UploadError` with why, in words, when it can't be kept, and
 * `UploadStopped` once `stopped` says the editor is gone (nothing more is sent then, and nothing is said).
 */
export async function uploadWikiImage(wiki: string, file: File, filename = file.name, opts: { stopped?: () => boolean } = {}, given: Partial<Via> = {}): Promise<Uploaded> {
  const via: Via = { ...live, ...given };
  const of = wikiOfKey(wiki);
  if (!of) throw new UploadError(FAILED());
  // Nothing invisible and at most the hub's 255 bytes, its extension kept: a name the hub would refuse is never sent.
  filename = cleanFilename(filename, file.type);
  const why = imageProblem({ name: filename, type: file.type, size: file.size });
  if (why) throw new UploadError(why);
  if (typeof navigator !== "undefined" && navigator.onLine === false) throw new UploadError(t("wiki.pic.offline"));
  // A send that fails (the line gone) is said as such, never as the line's own words.
  const sent: Send = (name, args) =>
    via.send(name, args).catch(() => {
      throw new UploadError(LOST());
    });
  let kept: string;
  try {
    kept = (
      await via.run(() =>
        uploadFile(sent, file, filename, file.type || "application/octet-stream", {
          fail: (reason) => uploadRefusal(reason),
          stopped: opts.stopped,
          relay: via.relay,
          binary: via.binary,
          pipelined: via.pipelined,
          fragment: via.fragment,
          slow: via.slow,
          direct: via.direct(),
        }),
      )
    ).id;
  } catch (e) {
    if (e instanceof UploadStopped || e instanceof UploadError) throw e;
    const said = e instanceof Error ? e.message : "";
    throw new UploadError(/^Couldn't read /.test(said) ? t("wiki.pic.unreadable") : said || FAILED());
  }
  if (opts.stopped?.()) throw new UploadStopped(filename);
  const alt = altFrom(filename);
  const a = await sent("wiki.asset_upload", { ...of, attachment: kept, filename, alt });
  if (!a.ok) throw new UploadError(uploadRefusal(a.reason));
  const asset = uploadedAsset(a.output);
  if (!asset) throw new UploadError(FAILED());
  return { asset, alt };
}
