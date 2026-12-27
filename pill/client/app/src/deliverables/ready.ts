// Every deliverable adapter, registered before anything draws a file (DL-2C), and fetched only then: the adapters (PDF,
// Office, media, code) are no part of the first screen. Whatever loads a screen waits for this too (`kit/later.tsx`).

let coming: Promise<void> | undefined;

/** Resolves once the adapters are registered; one that failed to come is asked for again. */
export const adaptersReady = (): Promise<void> =>
  (coming ??= import("./boot").then(
    (m) => m.bootDeliverables(),
    (e: unknown) => {
      coming = undefined;
      throw e;
    },
  ));
