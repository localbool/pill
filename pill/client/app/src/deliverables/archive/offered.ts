// Whether the hub on the line offers archives opened in the app (`feat:deliverable_archive_browser`). The rules that tell
// one kind of file from another ask it of this leaf, which knows no engine; `features.ts` says what it answers.

let said: () => boolean = () => false;

/** Says how to tell (`features.ts`, once); returns the undo, for tests. */
export function archivesOfferedBy(fn: () => boolean): () => void {
  const was = said;
  said = fn;
  return () => void (said = was);
}

/** Whether an archive opens as one here: unsaid, it is a file nothing draws, as before. */
export const archivesOffered = (): boolean => said();
