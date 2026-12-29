// Copying to the clipboard wherever the app runs: a browser on https, the PWA, the phone's and the desktop's webviews,
// and a hub opened over plain http (a tailnet address), where the Clipboard API is not there at all. The iOS and Android
// apps go by their bridge (`platform.clipboard`): their web view's own asks, or refuses, where the app may not.

import { t } from "./i18n/t";
import { wordsBy } from "./kit/wordsBy";
import { getPlatform } from "./platform/index";

/** The app's own clipboard, where the device has one for it. */
function native() {
  try {
    return getPlatform().clipboard ?? null;
  } catch {
    // No platform here (a unit test's world).
    return null;
  }
}

/**
 * The old way, through a selection: an offscreen field, selected and copied. Runs at once, so it still counts as the
 * tap that asked for it where that matters (Safari). 16px keeps iOS from zooming to the field; `setSelectionRange`
 * is what selects it in iOS's webviews; focus goes back where it was, without a scroll.
 */
function bySelection(text: string): boolean {
  if (typeof document === "undefined" || !document.body) return false;
  const was = document.activeElement as HTMLElement | null;
  const el = document.createElement("textarea");
  el.value = text;
  el.setAttribute("readonly", "");
  el.setAttribute("aria-hidden", "true");
  el.tabIndex = -1;
  Object.assign(el.style, { position: "fixed", top: "0", left: "-9999px", opacity: "0", fontSize: "16px" });
  document.body.append(el);
  let ok = false;
  try {
    el.focus({ preventScroll: true });
    el.select();
    el.setSelectionRange(0, text.length);
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    el.remove();
    if (was && was !== document.body && typeof was.focus === "function") {
      try {
        was.focus({ preventScroll: true });
      } catch {}
    }
  }
  return ok;
}

/**
 * Puts `text` on the clipboard: true only when it is there. `quiet`: nobody pressed for it (a program's copy), so the
 * old way, which takes the focus for a moment and is refused without a press anyway, is never tried. `sensitive`: it may
 * be a password (another machine's clipboard, or whatever a program copied, so every quiet one): the app keeps it from
 * being shown, or handed on to the member's other devices.
 */
export async function copyText(text: string, quiet = false, sensitive = quiet): Promise<boolean> {
  if (!text) return false;
  const app = native();
  // Nothing is waited for where no app has one, so the page's own way is still the tap that asked (WebKit).
  if (!app) return webCopy(text, quiet);
  // `null`: an app from before it had one. The web view's then.
  return (await app.write(text, sensitive)) ?? webCopy(text, quiet);
}

/** The page's own way. */
async function webCopy(text: string, quiet = false): Promise<boolean> {
  const clip = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  if (!clip?.writeText) return !quiet && bySelection(text);
  try {
    await clip.writeText(text);
    return true;
  } catch {
    // Refused (no permission, a page the browser won't let write): the old way. It runs after the promise settles,
    // past the tap that asked: Chromium and Firefox still allow it, WebKit may not; what it returns says which.
    return !quiet && bySelection(text);
  }
}

/**
 * Puts text still on its way on the clipboard, asked for by the press this runs in: true only when it is there. WebKit
 * (Safari, a home-screen app, the Mac app) refuses a write once anything was waited for, so the clipboard is given the
 * promise itself, in the press. Rejects as `text` does.
 */
export async function copyWhenReady(text: Promise<string>): Promise<boolean> {
  const clip = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  if (!native() && typeof clip?.write === "function" && typeof ClipboardItem === "function") {
    let written: Promise<boolean>;
    try {
      const blob = text.then((t) => new Blob([t], { type: "text/plain" }));
      // Its refusal is `text`'s own, said below.
      blob.catch(() => undefined);
      written = clip.write([new ClipboardItem({ "text/plain": blob })]).then(() => true, () => false);
    } catch {
      // A browser whose items take no promise.
      written = Promise.resolve(false);
    }
    const got = await text;
    if (await written) return true;
    // Not through a selection: it would take the focus, and a phone's keys with it, for a write most likely refused too.
    try {
      await clip.writeText(got);
      return true;
    } catch {
      return false;
    }
  }
  const got = await text;
  // Another machine's clipboard may hold a password: the app keeps it from being shown, or handed on.
  return (await native()?.write(got, true)) ?? webCopy(got);
}

/** What was on the clipboard, or why nothing was read: refused (`blocked`), or no text there (`empty`). */
export type ClipboardRead = { ok: true; text: string } | { ok: false; reason: "blocked" | "empty" };

/** The text on this device's clipboard, for a press that asked for it. */
export async function readClipboardText(): Promise<ClipboardRead> {
  const said = (text: string): ClipboardRead => (text ? { ok: true, text } : { ok: false, reason: "empty" });
  const app = native();
  const kept = app ? await app.read() : null;
  if (kept) return kept.status === "ok" ? said(kept.text) : { ok: false, reason: kept.status };
  try {
    // Not there at all over plain http.
    return said(await navigator.clipboard.readText());
  } catch {
    return { ok: false, reason: "blocked" };
  }
}

export type EntityKind = "thread" | "task" | "outcome" | "ask" | "notice";

const COPIED: Record<EntityKind, string> = wordsBy({ thread: "common.app.copied.thread", task: "common.app.copied.task", outcome: "common.app.copied.outcome", ask: "common.app.copied.ask", notice: "common.app.copied.notice" });

/** What the toast says after a copy: never the ID itself. */
export function copiedWords(kind: EntityKind, ok: boolean): string {
  return ok ? COPIED[kind] : t("common.kit.menu.idNotCopied");
}

/** The one toast's listeners (`CopyToast`): told every copy's words, and whether it was made. */
type Heard = (words: string, ok: boolean) => void;
const heard = new Set<Heard>();
export function onCopied(listen: Heard): () => void {
  heard.add(listen);
  return () => void heard.delete(listen);
}

/** Copies a thread's, task's, outcome's, ask's or notice's ID, and says how that went. */
export async function copyEntityId(kind: EntityKind, id: string): Promise<boolean> {
  const ok = await copyText(id);
  const words = copiedWords(kind, ok);
  for (const listen of heard) listen(words, ok);
  return ok;
}
