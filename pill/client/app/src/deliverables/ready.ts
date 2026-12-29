// Every deliverable adapter, registered before anything draws a file (DL-2C), and fetched only then: the adapters (PDF,
// Office, media, code) are no part of the first screen. Whatever loads a screen waits for this too (`kit/later.tsx`).
// With them comes what a file's note fields attach with (`notes/noteAttachRegistry.tsx`), which reads kept pictures as an
// ask's media are read: nothing on the first screen does either.

let coming: Promise<void> | undefined;

/** Resolves once the adapters and the notes' attachments are registered; one that failed to come is asked for again. */
export const adaptersReady = (): Promise<void> =>
  (coming ??= Promise.all([import("./boot"), import("./notes/noteAttachRegistry")]).then(
    ([m, notes]) => {
      m.bootDeliverables();
      notes.bootNoteAttach();
    },
    (e: unknown) => {
      coming = undefined;
      throw e;
    },
  ));
