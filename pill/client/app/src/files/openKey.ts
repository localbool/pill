// The key an open goes by (`threadFile.ts`): a second open of the same key while it runs is the same open, and a
// composer stops what its chips were opening by these keys (`thread/chipOpens.ts`). A file still on this device goes
// by its own bytes (the `Blob` itself); these say the rest.

export const openKey = {
  /** A file the hub keeps, by its id. */
  kept: (id: string) => `att:${id}`,
  /** A file a thread names, by the thread, its path and the machine asked for (none: the thread's own). */
  path: (thread: string | null, path: string, node?: string | null) => `file:${node ?? ""}:${thread ?? ""}:${path}`,
};
