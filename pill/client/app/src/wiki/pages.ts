// A project's Wiki docs as rows, for the sidebar's count and the Wiki itself (`Wiki.tsx`, fetched when it is opened).

import { useRows } from "../sync";

/** A project's pages, archived ones too, kept current. */
export function useWikiPages(project: () => string | null) {
  return useRows("wiki_page", () => (project() ? { kind: "wiki_page", where: { project: project()! } } : null));
}
