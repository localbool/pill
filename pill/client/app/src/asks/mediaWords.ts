// Why media could not be read, in a row's two words. Apart from what reads it (`askMedia.ts`): a picture in a reply says
// the same (`md/LocalImage.tsx`), and that comes with the first screen, which reads no ask's media.

import type { MediaKind } from "./askMedia";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/inbox";

/** Why a `src` that may be shown could not be read, in a row's two words (`AskAttached.tsx`): played, or looked at. */
export function unavailable(kind: MediaKind | null): string {
  return kind === "audio" || kind === "video" ? t("inbox.media.noPlayback") : t("inbox.media.noPreview");
}

/** Why a source could not be read when its machine or sandbox is away, not the file: the person can try again later. */
export const SOURCE_OFFLINE = (): string => t("inbox.media.offline");

const AWAY = /sandbox is away|\bis away\b|went away|did not answer|\bis offline\b|no machine is connected|not connected/i;

/**
 * Why media could not be read, in a row's two words: never the words a machine or the hub said, which may name a
 * folder (`/workspace/…`, `/Users/…`) or end in an OS error (`(os error 2)`). Its machine or sandbox away: Source
 * offline. Anything else (a file gone, nothing kept under its id, a read that failed): its kind's own
 * (`unavailable`).
 */
export function mediaErrorText(err: unknown, kind: MediaKind | null): string {
  const said = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  return AWAY.test(said) ? SOURCE_OFFLINE() : unavailable(kind);
}
