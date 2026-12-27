// An archive opened for a view: its list read once per file, let go when the file changes or the view leaves, read again
// when asked (Try again, Load after a Cancel) or once a new line opens.

import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import type { DeliverableAdapterProps } from "../adapterContract";
import { rangeMayRemint, remintGuard, viewKey } from "../adapters/remint";
import { useReread } from "../adapters/shared";
import { useDeliverableHost } from "../hostContext";
import { deliverableExt } from "../office/officeFormats";
import { throttled } from "../../files/progress";
import type { StreamProgress } from "../../files/progress";
import { ArchiveSource } from "./byteSource";
import { TAR_MOST, archiveFormatOf, archiveLabel, letGo, troubleOf } from "./formats";
import type { ArchiveFormat, ArchiveTrouble, OpenedArchive } from "./formats";
import { openTar } from "./tarReader";
import { openZip } from "./zipReader";

export type ArchiveLoad = { s: "wait" } | { s: "ok"; archive: OpenedArchive } | { s: "stopped" } | { s: "bad"; why: ArchiveTrouble; size: number | null };

export interface ArchiveOpening {
  load: () => ArchiveLoad;
  progress: () => StreamProgress | null;
  format: () => ArchiveFormat;
  /** `ZIP`, `TAR.GZ`. */
  label: () => string;
  /** The archive's own size, where it is known. */
  size: () => number | null;
  cancel: () => void;
  retry: () => void;
  /** The address its files are read from now, and a fresh one asked of the host and read from (null when none came). */
  url: () => string;
  remint: () => Promise<string | null>;
  /** Keeps the archive's bytes to be had until the returned function runs, though its view leaves: a download under way. */
  keep: () => () => void;
}

/** `card`: no more is read than a card may (a zip's directory, at most a MiB of it; nothing of a tar). */
export function useArchive(view: DeliverableAdapterProps, card = false): ArchiveOpening {
  const host = useDeliverableHost();
  const ext = createMemo(() => deliverableExt(view.deliverable));
  const format = createMemo<ArchiveFormat>(() => archiveFormatOf(view.deliverable.media_type, ext()) ?? "zip");
  const [load, setLoad] = createSignal<ArchiveLoad>({ s: "wait" }, { ownedWrite: true });
  const [progress, setProgress] = createSignal<StreamProgress | null>(null, { ownedWrite: true });
  const [turn, setTurn] = createSignal(0, { ownedWrite: true });
  const guard = remintGuard();
  let source: ArchiveSource | null = null;
  let ctl: AbortController | null = null;
  /** The address Try again was given, ahead of the view's own. */
  let fresh: string | null = null;

  const file = () => viewKey(view.deliverable, view.revision);
  // As words: a record read again is a new object, and reads nothing again.
  const key = createMemo(() => `${format()}|${file()}|${turn()}|${view.fileUrl ? "" : "none"}`);
  createEffect(key, () => {
    const url = fresh ?? untrack(() => view.fileUrl);
    fresh = null;
    setProgress(null);
    setLoad({ s: "wait" });
    const how = untrack(format);
    if (!url || (card && how !== "zip")) return;
    const said = untrack(() => view.revision?.byte_size) ?? null;
    if (how !== "zip" && said !== null && said > TAR_MOST) return void setLoad({ s: "bad", why: "too-large", size: said });
    const mine = new AbortController();
    ctl = mine;
    const src = new ArchiveSource(url, {
      remint: () => host?.remintFileUrl?.() ?? Promise.resolve(null),
      mayRemint: (age) => rangeMayRemint(guard, untrack(file), age),
    });
    source = src;
    const heard = throttled((p) => !mine.signal.aborted && void setProgress(p));
    const opened = how === "zip" ? openZip(src, { signal: mine.signal, card }) : openTar(src.pieces(TAR_MOST, mine.signal, heard), how, { signal: mine.signal });
    void opened.then(
      (archive) => {
        heard.stop();
        if (!mine.signal.aborted) setLoad({ s: "ok", archive });
      },
      (e: unknown) => {
        heard.stop();
        if (mine.signal.aborted) return;
        const t = letGo(e) ? null : troubleOf(e);
        setLoad(t ? { s: "bad", why: t.why, size: t.size } : { s: "stopped" });
      },
    );
    return () => {
      mine.abort();
      heard.stop();
      if (source === src) source = null;
      src.close();
    };
  });
  // The address alone changed. A revision's bytes are the same behind any address of it; a live file's may not be, unless
  // this source asked for the address itself.
  createEffect(
    () => view.fileUrl,
    (url) => {
      if (!source || !url || url === source.url) return;
      if (untrack(() => view.revision) || source.reminting) source.adopt(url);
      else setTurn((n) => n + 1);
    },
  );
  onCleanup(() => ctl?.abort());

  const dropped = () => {
    const l = load();
    return l.s === "bad" && l.why === "dropped";
  };
  const retry = useReread(
    dropped,
    () => view.fileUrl,
    (url) => {
      fresh = url;
      setTurn((n) => n + 1);
    },
    { follows: false },
  );
  return {
    load,
    progress,
    format,
    label: () => archiveLabel(format(), ext()),
    size: () => {
      const l = load();
      return view.revision?.byte_size ?? (l.s === "bad" ? l.size : null);
    },
    cancel: () => {
      if (untrack(load).s !== "wait") return;
      ctl?.abort();
      setProgress(null);
      setLoad({ s: "stopped" });
    },
    retry,
    url: () => source?.url ?? untrack(() => view.fileUrl),
    remint: () => source?.remint() ?? Promise.resolve(null),
    keep: () => source?.keep() ?? (() => undefined),
  };
}
