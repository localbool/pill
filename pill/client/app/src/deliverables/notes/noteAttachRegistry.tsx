// The app's own parts a deliverable's note fields need to carry files and references, handed to Notes once at
// startup (App.tsx, right after `bootDeliverables()`), as the mic is (`deliverables/mic.tsx`): the upload over the
// hub's line (`attach/transfer.ts`, in its turn, relay-paced), the Attach window (`RefPicker`), the app's titles and
// drags of references, opening one, and a kept file's preview and download. Notes and the surface stay free of the
// hub's line and the router: drawn on the server or in a page of its own, they simply have no Attach.

import type { Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";
import { isSlowRelay, lineTakesBytes, mayCrossRelay, send, useRow } from "../../sync";
import { directUpload, hubPipelinesUploads, relayFragment } from "../../files/stream";
import { plainReason } from "../../attach/format";
import { inTurn, uploadFile } from "../../attach/transfer";
import { carriesOurs, carriesRef, clearOwnDrag, readRef } from "../../attach/drag";
import { openEntity, rememberTitle, titleNow } from "../../attach/entities";
import { RefMark } from "../../attach/RefMark";
import { useKeptPicture } from "../../asks/askMedia";
import { later, nothing } from "../../kit/later";
import { readKept } from "../../files/threadFile";
import { saveFileData } from "../../files/download";
import { registerNoteAttach, type NoteAttachHost, type NoteRef, type NoteUploader } from "./noteAttach";
import "../../i18n/catalogs/en/files";
import { t } from "../../i18n/t";

/** One file up the hub's line, as an ask's comment's files go (`asks/fileUploads.ts`). */
export const hubUpload: NoteUploader = (file, o) =>
  inTurn(() =>
    uploadFile((n, args) => send(n, args).answer as Promise<{ ok: boolean; output?: unknown; reason?: unknown }>, file, o.name, o.mime, {
      fail: (reason) => plainReason(reason, t("files.attach.notUploaded", { name: o.name })),
      stopped: o.stopped,
      relay: mayCrossRelay,
      binary: lineTakesBytes,
      direct: directUpload(),
      pipelined: hubPipelinesUploads,
      fragment: relayFragment,
      slow: isSlowRelay,
      onProgress: o.onProgress,
    }),
  );

/** The Attach window, fetched after the first screen (App.tsx, `SOON`): this module comes with the app, and draws none there. */
export const NoteRefPicker = later(() => import("../../attach/RefPicker"), "RefPicker", nothing);

/** The Attach window over the file's thread: only what the hub lets that thread be handed. */
function Picker(props: { draft: string; open: boolean; onOpenChange: (open: boolean) => void; thread?: string | null; project?: string | null; onPick: (r: NoteRef) => void; onFiles: (files: File[]) => void }): JSX.Element {
  const thread = useRow("thread", () => (props.open ? (props.thread ?? null) : null));
  return (
    <NoteRefPicker
      draft={props.draft}
      open={props.open}
      onOpenChange={props.onOpenChange}
      self={props.thread ?? null}
      project={props.project ?? null}
      threadRow={thread() ?? null}
      onPick={(r) => props.onPick(r)}
      onFiles={(files) => props.onFiles(files)}
    />
  );
}

/** The app's parts; `over` stands some in (a page of its own: a stand-in upload). */
export function makeNoteAttachHost(over: Partial<NoteAttachHost> = {}): NoteAttachHost {
  return {
    upload: hubUpload,
    Picker,
    open: (kind, id) => void openEntity(kind, id),
    title: (id) => titleNow(id),
    Mark: RefMark,
    remember: (id, title) => rememberTitle(id, title),
    picture: (id: Accessor<string>, mime: Accessor<string>, size: Accessor<number | null>) => useKeptPicture(id, mime, size),
    download: async (id, name) => {
      const got = await readKept(null, id, {});
      await saveFileData({ data: got.blob, name: name || got.name, mime: got.mime });
    },
    drag: { carriesRef, carriesOurs, readRef: (e) => readRef(e), clearOwnDrag },
    ...over,
  };
}

/** Hands Notes the app's attachments (App.tsx, once, right after `bootDeliverables()`). */
export function bootNoteAttach(): void {
  registerNoteAttach(makeNoteAttachHost());
}
