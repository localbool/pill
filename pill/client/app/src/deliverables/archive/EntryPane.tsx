// One file of an archive, open beside its list (or in its place, where there is room for one): a head that says which
// file this is, and under it the viewer the app has for a file of that kind, or the card that says why there is none.
//
// The viewer is lent a host of its own. The surface's bar speaks for the archive, so nothing the viewer says or offers
// may reach it: its save state is not the archive's, its Download is this file's, its tools stand under this head, and
// Find is the list's (its own, in an archive of one file). Its bytes are held as any file's read over a line are (`localBytes.ts`), so nothing in an archive
// is ever a page of the app's own origin, and are let go of as it leaves.

import { Loading, Show, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { DeliverableAdapterProps } from "../adapterContract";
import { isGzip } from "../adapters/safety";
import { DROPPED, DroppedCard, Glyph, useReread } from "../adapters/shared";
import { DeliverableHostContext, useDeliverableHost } from "../hostContext";
import type { DeliverableHost } from "../hostContext";
import { dropLocalFile, holdLocalFile } from "../localBytes";
import { bareExtension, resolveDeliverableAdapter } from "../registry";
import { nameParts } from "../surfaceModel";
import type { DeliverableRecord, DeliverableRevisionRecord } from "../types";
import { StreamProgressBar } from "../../kit/StreamProgressBar";
import { sizeWords, throttled } from "../../files/progress";
import type { StreamProgress } from "../../files/progress";
import { PREVIEW_ENTRY_MOST, blobOf, letGo, troubleOf } from "./formats";
import type { ArchiveEntry, ArchiveTrouble, OpenedArchive } from "./formats";
import { After, Bars, Card, LIMIT_LINE } from "./cards";
import type { CardAct } from "./cards";
import { entryGlyph, entryLabel, entryMime, isSvg, planOf, savable } from "./entryKind";
import type { EntryPlan } from "./entryKind";
import { folderOf, nameOf } from "./paths";
import type { ArchiveOpening } from "./useArchive";
import "../../i18n/catalogs/en/deliverables";
import { t } from "../../i18n/t";

/** How long the last file is held, or nothing is said, while the next is read. */
export const HOLD_MS = 150;
/** When a read says how far it has got, counted from its bars. */
const FIGURES_MS = 450;

type Why = Exclude<EntryPlan, "read"> | ArchiveTrouble;
type Shown = { s: "none" } | { s: "reading"; entry: ArchiveEntry } | { s: "view"; entry: ArchiveEntry; blob: Blob } | { s: "card"; entry: ArchiveEntry; why: Why };

/** An entry's Download, whoever presses it: given the bytes where they are in hand; `failed` shows why, and says whether it could. */
export type SaveEntry = (entry: ArchiveEntry, held: Blob | null, failed: (why: ArchiveTrouble) => boolean) => void;

export function EntryPane(props: {
  view: DeliverableAdapterProps;
  archive: OpenedArchive;
  entry: ArchiveEntry;
  /** Back to the list, where this stands in its place. */
  contents: (() => void) | null;
  title: (el: HTMLElement) => void;
  save: SaveEntry;
  saving: (entry: ArchiveEntry) => boolean;
  /** Where the archive is read from (`useArchive`): Try again reads from a fresh address of it. */
  from: Pick<ArchiveOpening, "url" | "remint">;
  /** The most bytes of an entry this device saves. */
  saveMost: number;
  /** It is the archive's one file, with no list beside it: Find in file is its own. */
  alone: boolean;
  /** The person opened it. One that opened by itself is let go of (`skip`) where it proves to be squeezed inside. */
  asked: () => boolean;
  skip: () => void;
}): JSX.Element {
  const outer = useDeliverableHost();
  const [shown, setShown] = createSignal<Shown>({ s: "none" }, { ownedWrite: true });
  const [progress, setProgress] = createSignal<StreamProgress | null>(null, { ownedWrite: true });
  const [turn, setTurn] = createSignal(0, { ownedWrite: true });
  const [toolsEl, setToolsEl] = createSignal<HTMLElement | null>(null, { ownedWrite: true });

  createEffect(
    () => ({ entry: props.entry, archive: props.archive, turn: turn() }),
    ({ entry, archive }) => {
      setProgress(null);
      const plan = planOf(entry);
      if (plan !== "read") return void setShown({ s: "card", entry, why: plan });
      const ctl = new AbortController();
      const wait = setTimeout(() => setShown({ s: "reading", entry }), HOLD_MS);
      const heard = throttled((p) => !ctl.signal.aborted && void setProgress(p));
      const land = (next: Shown) => {
        clearTimeout(wait);
        heard.stop();
        if (!ctl.signal.aborted) setShown(next);
      };
      blobOf(archive.extract(entry, { most: PREVIEW_ENTRY_MOST, signal: ctl.signal, onProgress: heard })).then(
        async (blob) => {
          if (isSvg(entry.path) && !untrack(props.asked) && isGzip(new Uint8Array(await blob.slice(0, 2).arrayBuffer())) && !ctl.signal.aborted) return props.skip();
          land({ s: "view", entry, blob });
        },
        (e: unknown) => land({ s: "card", entry, why: letGo(e) ? "dropped" : troubleOf(e).why }),
      );
      return () => {
        ctl.abort();
        clearTimeout(wait);
        heard.stop();
      };
    },
  );

  const why = () => {
    const s = shown();
    return s.s === "card" && s.entry === props.entry ? s.why : null;
  };
  const retry = useReread(
    () => why() === "dropped",
    () => props.from.url(),
    () => setTurn((n) => n + 1),
    // The archive's own address, asked for through what reads it: the way to the hub may be another by now.
    { follows: false, host: { remintFileUrl: () => props.from.remint(), line: () => outer?.line?.() ?? 0 } },
  );
  const held = () => {
    const s = untrack(shown);
    return s.s === "view" && s.entry === untrack(() => props.entry) ? s.blob : null;
  };
  let gone = false;
  onCleanup(() => void (gone = true));
  const save = () => {
    const entry = untrack(() => props.entry);
    props.save(entry, held(), (failed) => {
      if (gone || untrack(() => props.entry) !== entry) return false;
      setShown({ s: "card", entry, why: failed });
      return true;
    });
  };
  const saves = () => savable(props.entry, why() as ArchiveTrouble | null, props.saveMost);
  const saving = () => props.saving(props.entry);

  /** What the viewer borrows: the surface's own host, but for all that is the archive's (see the top of this file). */
  const inner = Object.create(outer, {
    toolsMount: { value: (inBar?: boolean) => (props.view.placement === "mobile" && !outer?.noTools ? (outer?.toolsMount(inBar) ?? null) : toolsEl()), enumerable: true },
    toolsInRow: { value: () => props.view.placement !== "mobile", enumerable: true },
    noTools: { value: false, enumerable: true },
    download: { value: save, enumerable: true },
    downloading: { value: saving, enumerable: true },
    downloadInBar: { value: () => true, enumerable: true },
    saveSink: { value: null, enumerable: true },
    imageNotes: { value: null, enumerable: true },
    offersUpload: { value: () => false, enumerable: true },
    unpackMost: { value: PREVIEW_ENTRY_MOST, enumerable: true },
    ...Object.fromEntries(["remintFileUrl", "navMount", "guardClose", "flushEdits"].map((k) => [k, { value: undefined, enumerable: true }])),
    ...Object.fromEntries((["registerFind", "findBarMount", "findFootMount"] as const).map((k) => [k, { get: () => (props.alone ? outer?.[k] : undefined), enumerable: true }])),
  }) as DeliverableHost;

  const name = createMemo(() => nameParts(nameOf(props.entry.path)));
  const folder = () => folderOf(props.entry.path);
  const view = createMemo(() => {
    const s = shown();
    return s.s === "view" ? s : null;
  });
  const card = createMemo(() => {
    const s = shown();
    return s.s === "card" ? s : null;
  });
  return (
    <>
      <div class="dlva-head">
        <Show when={props.contents}>
          {(back) => (
            <button type="button" class="dla-tool dlva-contents" onClick={() => back()()}>
              <Glyph i="i-bullets" />
              {t("deliverables.archive.contents")}
            </button>
          )}
        </Show>
        <Glyph i={entryGlyph(props.entry.path)} class="ic dlva-ic" />
        <h3 class="dlva-title" tabindex={-1} title={props.entry.path} ref={(el: HTMLElement) => props.title(el)}>
          <bdi dir="auto" class="dlva-stem">
            {name().stem}
          </bdi>
          <Show when={name().ext}>
            <span class="dlva-ext">{name().ext}</span>
          </Show>
        </h3>
        <Show when={folder()}>
          <span class="dlva-path" title={folder()}>
            <bdi dir="ltr">{folder()}</bdi>
          </span>
        </Show>
        <span class="dlva-size">
          <bdi dir="ltr">{sizeWords(props.entry.size)}</bdi>
        </span>
        <Show when={saves()}>
          <button type="button" class="dla-tool dlva-dl" aria-label={t("deliverables.archive.downloadFile")} title={t("deliverables.archive.downloadFile")} aria-disabled={saving() ? "true" : undefined} onClick={save}>
            <Glyph i="i-dl" />
            <span class="dlva-dl-w">{t("deliverables.archive.downloadFile")}</span>
          </button>
        </Show>
      </div>
      <div class="dlva-tools" ref={(el: HTMLElement) => setToolsEl(el)} />
      <div class="dlva-body">
        <Show when={shown().s === "reading"}>
          <div class="dlva-reading">
            <StreamProgressBar progress={progress()} label={nameOf(props.entry.path)} delay={FIGURES_MS} fallback={<Bars n={3} label={t("deliverables.pr.opening")} />} compact />
          </div>
        </Show>
        <Show when={view()} keyed>
          {(v) => (
            <DeliverableHostContext value={inner}>
              <EntryView view={props.view} entry={v.entry} blob={v.blob} />
            </DeliverableHostContext>
          )}
        </Show>
        <Show when={card()} keyed>
          {(c) => (
            <Show when={c.why !== "dropped"} fallback={<DeliverableHostContext value={inner}><DroppedCard why={DROPPED.title} retry={retry} /></DeliverableHostContext>}>
              <EntryCard entry={c.entry} why={c.why} save={savable(c.entry, c.why as ArchiveTrouble, props.saveMost) ? { label: t("deliverables.archive.downloadFile"), run: save, download: true, busy: saving } : null} whole={wholeAct(outer, t("deliverables.archive.downloadArchive"))} />
            </Show>
          )}
        </Show>
      </div>
    </>
  );
}

/** The archive's own Download, on a card: the host's, where it offers one. */
export const wholeAct = (host: DeliverableHost | null, label: string): CardAct | null =>
  host?.download ? { label, run: () => void host.download?.(), download: true, busy: () => !!host.downloading?.() } : null;

/** Why a file of the archive is not drawn. One that can't be unpacked offers the archive; any other, itself. */
function EntryCard(props: { entry: ArchiveEntry; why: Why; save: CardAct | null; whole: CardAct | null }): JSX.Element {
  const path = () => props.entry.path;
  const kind = () => entryLabel(path());
  const size = () => sizeWords(props.entry.size);
  const own = () => props.save ?? props.whole;
  switch (props.why) {
    case "encrypted":
      return <Card icon="i-lock" line={t("deliverables.archive.encrypted")} tokens={[kind(), size()]} acts={[props.whole]} />;
    case "unsupported":
      return <Card icon="i-box" line={t("deliverables.archive.cantExtractThisFile")} tokens={[props.entry.unsupported ?? kind(), size()]} acts={[props.whole]} />;
    case "nested":
      return <Card icon="i-box" line={t("deliverables.archive.nestedArchive")} tokens={[kind(), size()]} acts={[own()]} />;
    case "empty":
      return <Card icon={entryGlyph(path())} line={t("deliverables.archive.emptyFile")} tokens={[size()]} />;
    case "none":
      return <Card icon={entryGlyph(path())} line={t("deliverables.open.noPreviewForThisKindOf")} tokens={[kind(), size()]} acts={[own()]} />;
    case "big":
    case "entry-too-large":
      return <Card icon={entryGlyph(path())} line={LIMIT_LINE["entry-too-large"]} tokens={[kind(), size()]} acts={[own()]} />;
    default:
      return <Card icon="i-fault" line={t("deliverables.archive.couldntReadThisFile")} tokens={[kind(), size()]} acts={[props.whole]} alert />;
  }
}

/** An entry's bytes in the viewer for its kind: read alone, with no notes of its own. */
function EntryView(props: { view: DeliverableAdapterProps; entry: ArchiveEntry; blob: Blob }): JSX.Element {
  const entry = untrack(() => props.entry);
  const name = nameOf(entry.path);
  const mime = entryMime(entry.path);
  const url = holdLocalFile(untrack(() => props.blob), { name, type: mime });
  onCleanup(() => dropLocalFile(url));
  const ext = bareExtension(name);
  const View = resolveDeliverableAdapter(mime, ext ? `.${ext}` : "").Component;
  const of = untrack(() => ({ deliverable: props.view.deliverable, revision: props.view.revision }));
  // Ids of its own, which no read or draft of the hub's files is kept by.
  const id = `archive:${of.deliverable.id}:${of.revision?.id ?? "live"}:${entry.id}`;
  const deliverable: DeliverableRecord = { ...of.deliverable, id, name, media_type: mime, source: { kind: "artifact", attachment: "" }, head_revision: id, revision_count: 1 };
  const revision = { ...(of.revision ?? { seq: 1, state: "committed" }), id, deliverable: id, sha256: "", byte_size: entry.size } as DeliverableRevisionRecord;
  const nothing = () => undefined;
  return (
    <Loading fallback={<After ms={HOLD_MS}><div class="dlva-reading"><Bars n={3} label={t("deliverables.pr.opening")} /></div></After>}>
      <View
        deliverable={deliverable}
        revision={revision}
        fileUrl={url}
        placement={props.view.placement}
        theme={props.view.theme}
        dimPaper={props.view.dimPaper}
        readOnly={true}
        notes={[]}
        selectedNoteId={null}
        activeSelection={null}
        notesOpen={false}
        onSelectAnchor={nothing}
        onNoteSelect={nothing}
        onSaveStateChange={nothing}
        onOutlineChange={nothing}
      />
    </Loading>
  );
}
